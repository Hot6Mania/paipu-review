/**
 * Shared Rule Adapter / MJAI Event Normalizer for Hololive Mahjong (`HoloJong`)
 * and custom-rule paipus across all local AI engines (Miai, Epsilon-Prism, PxR).
 *
 * Mirrors `holo-tracker`'s `miai_adapter.py` + `epsilon_adapter.py` rule adaptations
 * while preserving 100% numerical parity on standard Tenhou / Majsoul / Riichi City paipus.
 *
 * Handled rule differences:
 *  1. 3P `nukidora` -> `kita` normalization & 3-seat array trimming
 *  2. Excess red-five demotion (<=1 red five per suit per round; no `5mr` in 3P)
 *     with per-seat hand consistency tracking
 *  3. Uniform score lifting for negative starting scores (`tobi-nashi`) and riichi under 1,000 pts
 *  4. Kan-dora reveal timing normalization (immediate open-kan dora -> MJAI deferred after dahai/kita/kan)
 *     + 5-dora indicator cap
 *  5. Nagashi Mangan (`流し満貫`) encoded as `hora` -> normalized to `ryukyoku(nagashimangan)`
 *     so AI engines never confuse it with Ron/Tsumo or deal-in
 *  6. Immediate 4-Kan abort (`四槓散了`) detection (ending right after 4th kan without rinshan draw/discard)
 *  7. Structured `rule_notes` generation for viewer UI transparency
 */

import type { MjaiEvent } from './types.ts';

const RED_SUIT: Record<string, 'm' | 'p' | 's'> = {
  '5mr': 'm',
  '5pr': 'p',
  '5sr': 's',
};

const RED_TO_PLAIN: Record<string, string> = {
  '5mr': '5m',
  '5pr': '5p',
  '5sr': '5s',
};

export function normalizeTileCode(raw: unknown): string {
  const s = String(raw ?? '').trim();
  if (s === '0m') return '5mr';
  if (s === '0p') return '5pr';
  if (s === '0s') return '5sr';
  return s;
}

export function plainTileCode(raw: unknown): string {
  const t = normalizeTileCode(raw);
  return RED_TO_PLAIN[t] ?? t;
}

export interface RoundAdaptFlags {
  excessRed: boolean;
  scoreShifted: boolean;
  scoreShiftAmount: number;
  belowZero: boolean;
  riichiUnder1000: boolean;
  kanDoraReordered: boolean;
  nagashiAsHoraNormalized: boolean;
  nagashiMangan: boolean;
  suukaikanImmediate: boolean;
  extraDoraCapped: boolean;
}

export interface AdaptedRoundResult {
  events: MjaiEvent[];
  /** Maps adapted event index `i` -> original index in `rawEvents`. */
  adaptedToRawIdx: number[];
  flags: RoundAdaptFlags;
}

/** The viewer supplies a raw prefix length, not an index in the reordered array. */
export function adaptWhatIfPrefix(events: MjaiEvent[], players: 3 | 4, rawStep: number) {
  if (!Number.isSafeInteger(rawStep) || rawStep < 1 || rawStep > events.length) {
    throw new Error('가상 분석 시점이 국의 범위를 벗어났습니다.');
  }
  const adapted = adaptRoundEventsForEngine(events, players);
  const pos = adapted.adaptedToRawIdx.indexOf(rawStep - 1);
  // A deferred or omitted indicator may have no corresponding decision at this point.
  if (pos < 0 || adapted.adaptedToRawIdx.slice(0, pos).some((i) => i >= rawStep)) {
    throw new Error('규칙 변환 후 대응하는 분석 시점을 찾을 수 없습니다.');
  }
  return { events: adapted.events, stepIdx: pos + 1 };
}

function isNagashiHoraEvent(ev: MjaiEvent, prevMeaningfulType: string, prevMeaningfulActor: number): boolean {
  if (ev.type !== 'hora') return false;
  const textFields = [ev.score_text, ev.reason, ev.yaku]
    .flat()
    .filter((v) => typeof v === 'string')
    .join(' ');
  if (/流し満貫|nagashi/i.test(textFields)) return true;

  // Hololive/custom exporter emitting Nagashi Mangan as a self-hora (`actor === target`)
  // right after a discard (impossible for a real Tsumo win, which must follow own `tsumo`).
  const actor = Number(ev.actor ?? -1);
  const target = Number(ev.target ?? actor);
  if (
    actor >= 0 &&
    actor === target &&
    prevMeaningfulType === 'dahai' &&
    prevMeaningfulActor >= 0
  ) {
    return true;
  }
  return false;
}

/**
 * Adapt a single round's MJAI events for standard-rule AI engines (Miai, Prism, PxR).
 * Standard Tenhou / Majsoul / Riichi City rounds pass through unmodified (1:1 identical).
 */
export function adaptRoundEventsForEngine(
  rawEvents: MjaiEvent[],
  players: 3 | 4,
): AdaptedRoundResult {
  const pnum: 3 | 4 = players === 3 ? 3 : 4;
  const flags: RoundAdaptFlags = {
    excessRed: false,
    scoreShifted: false,
    scoreShiftAmount: 0,
    belowZero: false,
    riichiUnder1000: false,
    kanDoraReordered: false,
    nagashiAsHoraNormalized: false,
    nagashiMangan: false,
    suukaikanImmediate: false,
    extraDoraCapped: false,
  };

  if (!rawEvents.length) {
    return { events: [], adaptedToRawIdx: [], flags };
  }

  // Pass 1: Deep clone, normalize tile codes & 3P trimming, demote excess red fives
  const cloned: MjaiEvent[] = rawEvents.map((ev) => structuredClone(ev));
  const redAllocated: Record<'m' | 'p' | 's', boolean> = {
    m: pnum === 3, // No 5mr in 3P
    p: false,
    s: false,
  };
  const seatHasRed: Array<Record<'m' | 'p' | 's', boolean>> = Array.from({ length: pnum }, () => ({
    m: false,
    p: false,
    s: false,
  }));
  let lastDiscardPai = '';

  const allocNewRed = (tile: unknown, seat: number | null): string => {
    const t = normalizeTileCode(tile);
    const suit = RED_SUIT[t];
    if (!suit) return t;
    if (!redAllocated[suit]) {
      redAllocated[suit] = true;
      if (seat !== null && seat >= 0 && seat < pnum) {
        seatHasRed[seat][suit] = true;
      }
      return t;
    }
    flags.excessRed = true;
    return RED_TO_PLAIN[t];
  };

  const spendSeatRed = (tile: unknown, seat: number): string => {
    const t = normalizeTileCode(tile);
    const suit = RED_SUIT[t];
    if (!suit) return t;
    if (seat >= 0 && seat < pnum && seatHasRed[seat][suit]) {
      seatHasRed[seat][suit] = false;
      return t;
    }
    flags.excessRed = true;
    return RED_TO_PLAIN[t];
  };

  const defaultScore = pnum === 3 ? 35000 : 25000;
  for (const ev of cloned) {
    if (ev.type === 'nukidora') {
      ev.type = 'kita';
      ev.pai = 'N';
    }
    const et = ev.type;
    if (et === 'start_kyoku') {
      const bakaze = String(ev.bakaze || 'E');
      ev.bakaze = ['E', 'S', 'W', 'N'].includes(bakaze) ? bakaze : 'E';
      ev.oya = ((Number(ev.oya ?? 0) % pnum) + pnum) % pnum;
      ev.kyoku = Math.max(1, Number(ev.kyoku ?? 1));
      ev.honba = Math.max(0, Number(ev.honba ?? 0));
      ev.kyotaku = Math.max(0, Number(ev.kyotaku ?? 0));
      const rawScores = Array.isArray(ev.scores) ? ev.scores.slice(0, pnum).map((x) => Number(x || 0)) : [];
      while (rawScores.length < pnum) rawScores.push(defaultScore);
      ev.scores = rawScores;
      ev.dora_marker = allocNewRed(ev.dora_marker ?? '1m', null);
      const rawTehais = Array.isArray(ev.tehais) ? ev.tehais : [];
      ev.tehais = Array.from({ length: pnum }, (_, s) => {
        const hand = Array.isArray(rawTehais[s]) ? rawTehais[s] : [];
        return hand.map((t) => allocNewRed(t, s));
      });
      lastDiscardPai = '';
    } else if (et === 'dora') {
      ev.dora_marker = allocNewRed(ev.dora_marker ?? '1m', null);
    } else if (et === 'tsumo') {
      const actor = Number(ev.actor ?? 0);
      ev.pai = allocNewRed(ev.pai ?? '?', actor);
    } else if (et === 'dahai') {
      const actor = Number(ev.actor ?? 0);
      ev.pai = spendSeatRed(ev.pai ?? '', actor);
      ev.tsumogiri = Boolean(ev.tsumogiri);
      lastDiscardPai = ev.pai;
    } else if (et === 'chi' || et === 'pon' || et === 'daiminkan') {
      const actor = Number(ev.actor ?? 0);
      let pai = normalizeTileCode(ev.pai ?? '');
      if (lastDiscardPai && plainTileCode(pai) === plainTileCode(lastDiscardPai)) {
        pai = lastDiscardPai;
      } else if (RED_SUIT[pai] && !redAllocated[RED_SUIT[pai]]) {
        pai = RED_TO_PLAIN[pai];
      }
      ev.pai = pai;
      if (Array.isArray(ev.consumed)) {
        ev.consumed = ev.consumed.map((t) => spendSeatRed(t, actor));
      }
    } else if (et === 'ankan') {
      const actor = Number(ev.actor ?? 0);
      if (Array.isArray(ev.consumed)) {
        ev.consumed = ev.consumed.map((t) => spendSeatRed(t, actor));
      }
    } else if (et === 'kakan') {
      const actor = Number(ev.actor ?? 0);
      ev.pai = spendSeatRed(ev.pai ?? '', actor);
      if (Array.isArray(ev.consumed)) {
        ev.consumed = ev.consumed.map((t) => normalizeTileCode(t));
      }
    } else if (et === 'hora' || et === 'ryukyoku') {
      // Hidden terminal hands may be null in the original log. Native parsers expect arrays.
      if (Array.isArray(ev.tehais)) {
        ev.tehais = ev.tehais.slice(0, pnum).map((h) => h == null ? [] : h.map(normalizeTileCode));
      }
      if (Array.isArray(ev.deltas) && ev.deltas.length > pnum) {
        ev.deltas = ev.deltas.slice(0, pnum).map((x) => Number(x || 0));
      }
      if (Array.isArray(ev.scores) && ev.scores.length > pnum) {
        ev.scores = ev.scores.slice(0, pnum).map((x) => Number(x || 0));
      }
      if (ev.pai !== undefined) {
        ev.pai = normalizeTileCode(ev.pai);
      }
    }
  }

  // Pass 2 & 3: Nagashi Mangan `hora` normalization, Kan-Dora timing normalization,
  // 5-dora indicator cap, and immediate 4-kan abort (`四槓散了`) detection.
  interface IndexedEvent {
    ev: MjaiEvent;
    rawIdx: number;
  }

  const normalized: IndexedEvent[] = [];
  const deferredDoras: IndexedEvent[] = [];
  let pendingOpenKans = 0;
  let totalDoras = cloned[0]?.type === 'start_kyoku' && cloned[0]?.dora_marker ? 1 : 0;
  let prevMeaningfulType = '';
  let prevMeaningfulActor = -1;
  let totalKans = 0;
  const kanSeats = new Set<number>();
  let lastActionType = '';

  const flushDeferredDoras = () => {
    while (deferredDoras.length > 0) {
      const d = deferredDoras.shift()!;
      if (totalDoras >= 5) {
        flags.extraDoraCapped = true;
        continue;
      }
      totalDoras++;
      normalized.push(d);
    }
  };

  for (let i = 0; i < cloned.length; i++) {
    const ev = cloned[i];
    const et = ev.type;

    if (et === 'start_kyoku') {
      normalized.push({ ev, rawIdx: i });
      continue;
    }

    // Detect Nagashi Mangan emitted as `hora` (possibly multiple achievers)
    if (isNagashiHoraEvent(ev, prevMeaningfulType, prevMeaningfulActor)) {
      flushDeferredDoras();
      const sumDeltas = new Array<number>(pnum).fill(0);
      const addDeltas = (src: unknown) => {
        if (!Array.isArray(src)) return;
        for (let s = 0; s < pnum; s++) sumDeltas[s] += Number(src[s] || 0);
      };
      addDeltas(ev.deltas);
      const firstRawIdx = i;
      while (
        i + 1 < cloned.length &&
        isNagashiHoraEvent(cloned[i + 1], prevMeaningfulType, prevMeaningfulActor)
      ) {
        i++;
        addDeltas(cloned[i].deltas);
      }
      normalized.push({
        ev: { type: 'ryukyoku', reason: 'nagashimangan', deltas: sumDeltas },
        rawIdx: firstRawIdx,
      });
      flags.nagashiAsHoraNormalized = true;
      flags.nagashiMangan = true;
      continue;
    }

    if (et === 'dora') {
      // If an open kan (daiminkan/kakan) has NOT yet completed its discard/kita/next-kan,
      // this `dora` was emitted prematurely (immediate open-kan dora rule).
      // Hold it until after the subsequent `dahai`/`kita`/kan so AI engines see MJAI-standard timing.
      if (pendingOpenKans > 0) {
        deferredDoras.push({ ev, rawIdx: i });
        flags.kanDoraReordered = true;
        continue;
      }
      if (totalDoras >= 5) {
        flags.extraDoraCapped = true;
        continue;
      }
      totalDoras++;
      normalized.push({ ev, rawIdx: i });
      continue;
    }

    if (et === 'daiminkan') {
      totalKans++;
      kanSeats.add(Number(ev.actor ?? -1));
      pendingOpenKans++;
      lastActionType = et;
      prevMeaningfulType = et;
      prevMeaningfulActor = Number(ev.actor ?? -1);
      normalized.push({ ev, rawIdx: i });
      continue;
    }

    if (et === 'kakan') {
      totalKans++;
      kanSeats.add(Number(ev.actor ?? -1));
      normalized.push({ ev, rawIdx: i });
      // Any prior open-kan dora resolves on this kan; this kakan adds a new pending dora
      if (deferredDoras.length > 0) {
        const d = deferredDoras.shift()!;
        if (totalDoras < 5) {
          totalDoras++;
          normalized.push(d);
        } else {
          flags.extraDoraCapped = true;
        }
      }
      pendingOpenKans = Math.max(0, pendingOpenKans - 1) + 1;
      lastActionType = et;
      prevMeaningfulType = et;
      prevMeaningfulActor = Number(ev.actor ?? -1);
      continue;
    }

    if (et === 'ankan') {
      totalKans++;
      kanSeats.add(Number(ev.actor ?? -1));
      normalized.push({ ev, rawIdx: i });
      // Flush any earlier pending open-kan dora; ankan's own dora follows immediately
      pendingOpenKans = 0;
      flushDeferredDoras();
      lastActionType = et;
      prevMeaningfulType = et;
      prevMeaningfulActor = Number(ev.actor ?? -1);
      continue;
    }

    if (et === 'kita') {
      normalized.push({ ev, rawIdx: i });
      pendingOpenKans = 0;
      flushDeferredDoras();
      lastActionType = et;
      prevMeaningfulType = et;
      prevMeaningfulActor = Number(ev.actor ?? -1);
      continue;
    }

    if (et === 'dahai') {
      normalized.push({ ev, rawIdx: i });
      pendingOpenKans = 0;
      flushDeferredDoras();
      lastActionType = et;
      prevMeaningfulType = et;
      prevMeaningfulActor = Number(ev.actor ?? -1);
      continue;
    }

    if (et === 'ryukyoku') {
      const reason = String(ev.reason || '').toLowerCase();
      if (reason === 'nagashimangan' || /流し満貫|nagashi/.test(reason)) {
        flags.nagashiMangan = true;
      }
      const isKanLast =
        lastActionType === 'ankan' || lastActionType === 'kakan' || lastActionType === 'daiminkan';
      if (
        isKanLast &&
        (reason === 'sukaikan' ||
          reason === 'suukaikan' ||
          reason === 'four_kans' ||
          (totalKans >= 4 && kanSeats.size >= 2))
      ) {
        flags.suukaikanImmediate = true;
      }
      pendingOpenKans = 0;
      flushDeferredDoras();
      normalized.push({ ev, rawIdx: i });
      continue;
    }

    if (et === 'hora' || et === 'end_kyoku') {
      pendingOpenKans = 0;
      flushDeferredDoras();
      normalized.push({ ev, rawIdx: i });
      continue;
    }

    if (et === 'tsumo' || et === 'chi' || et === 'pon') {
      lastActionType = et;
      prevMeaningfulType = et;
      prevMeaningfulActor = Number(ev.actor ?? -1);
    }

    normalized.push({ ev, rawIdx: i });
  }

  flushDeferredDoras();

  const outEvents = normalized.map((x) => x.ev);
  const adaptedToRawIdx = normalized.map((x) => x.rawIdx);

  // Pass 4: Uniform score shift for negative starting scores (`tobi-nashi`)
  // or riichi declared with < 1,000 points.
  if (outEvents.length > 0 && outEvents[0].type === 'start_kyoku' && Array.isArray(outEvents[0].scores)) {
    const curScores = outEvents[0].scores.slice(0, pnum).map((x) => Number(x || 0));
    const minStart = Math.min(...curScores);
    let minReachScore: number | null = null;
    const simScores = [...curScores];
    for (let i = 1; i < outEvents.length; i++) {
      const ev = outEvents[i];
      if (ev.type === 'reach') {
        const a = Number(ev.actor ?? -1);
        if (a >= 0 && a < pnum) {
          if (minReachScore === null || simScores[a] < minReachScore) {
            minReachScore = simScores[a];
          }
        }
      } else if (ev.type === 'reach_accepted') {
        const a = Number(ev.actor ?? -1);
        if (a >= 0 && a < pnum) {
          simScores[a] -= 1000;
        }
      }
    }

    let shift = 0;
    if (minStart < 0) {
      flags.belowZero = true;
      shift = Math.max(shift, Math.ceil(-minStart / 1000) * 1000);
    }
    if (minReachScore !== null && minReachScore < 1000) {
      flags.riichiUnder1000 = true;
      shift = Math.max(shift, Math.ceil((1000 - minReachScore) / 1000) * 1000);
    }
    if (shift > 0) {
      outEvents[0].scores = curScores.map((s) => s + shift);
      flags.scoreShifted = true;
      flags.scoreShiftAmount = shift;
    }
  }

  return { events: outEvents, adaptedToRawIdx, flags };
}

export interface RuleNotesSummaryInput {
  engine: 'miai' | 'prism' | 'pxr' | 'custom';
  akaFlag?: boolean;
  roundFlags: RoundAdaptFlags[];
  outsideRulesCount?: number;
}

/**
 * Build viewer-compatible `rule_notes` entries summarizing any Hololive / custom-rule
 * adaptations performed during review. Returns an empty array on standard games.
 */
export function buildRuleNotesFromAdaptation(
  input: RuleNotesSummaryInput,
): Array<Record<string, unknown>> {
  const notes: Array<Record<string, unknown>> = [];
  const prefix = `${input.engine}_`;

  if (input.akaFlag === false) {
    notes.push({ type: `${prefix}no_red_fives`, code: 'no_red_fives' });
  }

  const excessRedKyokus: number[] = [];
  const belowZeroKyokus: Array<{ kyoku: number; shift: number }> = [];
  const riichiUnder1000Kyokus: Array<{ kyoku: number; shift: number }> = [];
  const kanDoraKyokus: number[] = [];
  const nagashiKyokus: number[] = [];
  let nagashiNormalized = false;
  const suukaikanKyokus: number[] = [];

  for (let i = 0; i < input.roundFlags.length; i++) {
    const fl = input.roundFlags[i];
    if (fl.excessRed) excessRedKyokus.push(i);
    if (fl.belowZero) belowZeroKyokus.push({ kyoku: i, shift: -fl.scoreShiftAmount });
    if (fl.riichiUnder1000) riichiUnder1000Kyokus.push({ kyoku: i, shift: -fl.scoreShiftAmount });
    if (fl.kanDoraReordered) kanDoraKyokus.push(i);
    if (fl.nagashiMangan) {
      nagashiKyokus.push(i);
      if (fl.nagashiAsHoraNormalized) nagashiNormalized = true;
    }
    if (fl.suukaikanImmediate) suukaikanKyokus.push(i);
  }

  if (excessRedKyokus.length > 0) {
    notes.push({
      type: `${prefix}excess_red_fives`,
      code: 'excess_red_fives',
      kyokus: excessRedKyokus,
    });
  }
  if (belowZeroKyokus.length > 0) {
    notes.push({
      type: `${prefix}below_zero`,
      code: 'below_zero',
      kyokus: belowZeroKyokus,
    });
  }
  if (riichiUnder1000Kyokus.length > 0) {
    notes.push({
      type: `${prefix}riichi_under_1000`,
      code: 'riichi_under_1000',
      kyokus: riichiUnder1000Kyokus,
    });
  }
  if (kanDoraKyokus.length > 0) {
    notes.push({
      type: `${prefix}kan_dora_reordered`,
      code: 'kan_dora_reordered',
      kyokus: kanDoraKyokus,
    });
  }
  if (nagashiKyokus.length > 0) {
    notes.push({
      type: `${prefix}nagashi_mangan`,
      code: 'nagashi_mangan',
      kyokus: nagashiKyokus,
      normalized_hora: nagashiNormalized,
    });
  }
  if (suukaikanKyokus.length > 0) {
    notes.push({
      type: `${prefix}suukaikan_immediate`,
      code: 'suukaikan_immediate',
      kyokus: suukaikanKyokus,
    });
  }
  if ((input.outsideRulesCount ?? 0) > 0) {
    notes.push({
      type: `${prefix}moves_skipped`,
      code: 'moves_skipped',
      count: input.outsideRulesCount,
    });
  }

  return notes;
}
