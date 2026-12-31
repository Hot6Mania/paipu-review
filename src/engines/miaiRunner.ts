/**
 * Browser-local Miai (Mikiri) Review & What-If runner.
 * Runs 100% locally via `@miai/mikiri-web` (WebGPU + WASM SIMD128 fallback)
 * using user-uploaded `.safetensors` models from the OPFS Model Vault.
 *
 * Mirrors `holo-tracker/review_worker/miai_adapter.py` so output matches
 * `holo-tracker`'s `ReviewResultV1` schema and `viewer.js` UI 1:1.
 */

import { MikiriClient, type WorkerTransport } from './mikiri/index.ts';
import type {
  ActionCandidate,
  MjaiEvent as MikiriEvent,
  StepAnalysisResult,
  WorkerRequest,
  WorkerResponse,
} from './mikiri/worker_protocol.ts';

function createMikiriWorkerTransport(): WorkerTransport {
  const worker = new Worker(new URL('./mikiri/worker.ts', import.meta.url), { type: 'module' });
  return {
    postMessage(msg: WorkerRequest) {
      worker.postMessage(msg);
    },
    onMessage(handler: (msg: WorkerResponse) => void) {
      worker.addEventListener('message', (ev: MessageEvent<WorkerResponse>) => handler(ev.data));
    },
    onError(handler: (err: Error) => void) {
      worker.addEventListener('error', (ev: ErrorEvent) => {
        handler(new Error(`mikiri: worker error: ${ev.message || 'unknown'}`));
      });
      worker.addEventListener('messageerror', () => {
        handler(new Error('mikiri: worker message deserialization error'));
      });
    },
    terminate() {
      worker.terminate();
    },
  };
}
import {
  getDesktopPlatform,
  isDesktopNativeApp,
  isNativeMikiriAvailable,
  runNativeAndroidMiaiReview,
  runNativeAndroidMiaiWhatIf,
} from '../native/androidBridge.ts';
import { mutateEventsForBoardEdit, sortMjaiTiles } from './boardEdit.ts';
import {
  adaptRoundEventsForEngine,
  adaptWhatIfPrefix,
  buildRuleNotesFromAdaptation,
  plainTileCode,
} from './holoRules.ts';
import { getMiaiScoringProfile, MIAI_HIST_UNIT } from './miaiReport.ts';
import {
  classifySeverity,
  isDecisionAtOrAfterReviewStart,
  MIAI_PT_NORM_SCALE,
  probToLosses,
  summarizeReviewSeats,
} from './summary.ts';
import type {
  GameMode,
  MjaiEvent,
  ReviewCandidate,
  ReviewDecision,
  ReviewProgress,
  ReviewResultV1,
  ReviewRound,
  WhatIfRequest,
  WhatIfResponse,
} from './types.ts';
import type { ParsedPaipu } from '../parsers/mjai.ts';

const MIAI_POINT_TIERS = [1500, 3000, 5000, 8000, 12000, 18000];

const PHYSICAL_TILES_4P: readonly string[] = [
  '1m', '2m', '3m', '4m', '5m', '6m', '7m', '8m', '9m',
  '1p', '2p', '3p', '4p', '5p', '6p', '7p', '8p', '9p',
  '1s', '2s', '3s', '4s', '5s', '6s', '7s', '8s', '9s',
  'E', 'S', 'W', 'N', 'P', 'F', 'C',
  '5mr', '5pr', '5sr',
];

const PHYSICAL_TILES_3P: readonly string[] = [
  '1m', '9m',
  '1p', '2p', '3p', '4p', '5p', '6p', '7p', '8p', '9p',
  '1s', '2s', '3s', '4s', '5s', '6s', '7s', '8s', '9s',
  'E', 'S', 'W', 'N', 'P', 'F', 'C',
  '5pr', '5sr',
];

const PHYS_ROW_4P = new Map(PHYSICAL_TILES_4P.map((t, i) => [t, i]));
const PHYS_ROW_3P = new Map(PHYSICAL_TILES_3P.map((t, i) => [t, i]));

function ptPerUnit(players: 3 | 4, bot: string): number {
  return getMiaiScoringProfile(players, bot).ptPerUnit;
}

function normTile(t: unknown): string {
  const s = String(t ?? '').trim();
  if (s === '0m') return '5mr';
  if (s === '0p') return '5pr';
  if (s === '0s') return '5sr';
  return s;
}

function makePrivateEvent(ev: MjaiEvent, seat: number, players: 3 | 4): MikiriEvent {
  const et = ev.type;
  if (et === 'start_kyoku') {
    const rawTehais = (ev.tehais || []) as string[][];
    const tehais = Array.from({ length: players }, (_, s) =>
      s === seat ? [...(rawTehais[s] || [])] : new Array(13).fill('?'),
    );
    return {
      type: 'start_kyoku',
      bakaze: ev.bakaze ?? 'E',
      dora_marker: normTile(ev.dora_marker ?? '1m'),
      kyoku: Number(ev.kyoku ?? 1),
      honba: Number(ev.honba ?? 0),
      kyotaku: Number(ev.kyotaku ?? 0),
      oya: Number(ev.oya ?? 0),
      scores: (ev.scores || []).slice(0, players).map((x) => Number(x || 0)),
      tehais,
    };
  }
  if (et === 'tsumo') {
    const actor = Number(ev.actor ?? 0);
    return {
      type: 'tsumo',
      actor,
      pai: actor === seat ? normTile(ev.pai) : '?',
    };
  }
  if (et === 'nukidora' || et === 'kita') {
    return { type: 'kita', actor: Number(ev.actor ?? 0), pai: 'N' };
  }
  return { ...ev };
}

/**
 * Adapt round events for Mikiri constraints (excess red fives, negative starting scores,
 * riichi under 1,000, kan-dora timing, nagashi mangan hora normalization, 3P trimming).
 */
function adaptRoundEventsForMiai(events: MjaiEvent[], players: 3 | 4) {
  return adaptRoundEventsForEngine(events, players);
}

export function estimateMiaiTenpaiFromTileDanger(
  res: StepAnalysisResult | null,
  players: 3 | 4,
  oppRiichi?: boolean[],
): number[] {
  const td = res?.tile_danger;
  const nOpp = players - 1;
  if (!td || !td.probs?.length || td.opponents < nOpp) {
    if (oppRiichi?.some(Boolean)) {
      return Array.from({ length: nOpp }, (_, o) => (oppRiichi[o] ? 1 : 0));
    }
    return [];
  }
  const physList = players === 3 ? PHYSICAL_TILES_3P : PHYSICAL_TILES_4P;
  const nCls = td.classes;
  const sumHit = new Array<number>(nOpp).fill(0);
  const maxHit = new Array<number>(nOpp).fill(0);

  for (let row = 0; row < physList.length && row < td.physical_tiles; row++) {
    // Exclude red-five duplicate rows so each of the 34 (4P) / 27 (3P) tile faces is counted once.
    if (physList[row].endsWith('r')) continue;
    for (let o = 0; o < nOpp; o++) {
      const base = (row * td.opponents + o) * nCls;
      const pSafe = Math.max(0, Math.min(1, td.probs[base] ?? 1));
      const pHit = Math.max(0, Math.min(1, 1 - pSafe));
      sumHit[o] += pHit;
      if (pHit > maxHit[o]) maxHit[o] = pHit;
    }
  }

  // E[sum_t P(Ron on t)] = P(tenpai) * E[# distinct Ron-able wait types | tenpai]
  const expectedWaits = players === 3 ? 1.9 : 1.8;
  const tenpai: number[] = [];
  for (let o = 0; o < nOpp; o++) {
    if (oppRiichi?.[o]) {
      tenpai.push(1);
    } else {
      const est = Math.max(maxHit[o], sumHit[o] / expectedWaits);
      tenpai.push(Number(Math.max(0, Math.min(0.99, est)).toFixed(4)));
    }
  }
  return tenpai;
}

function extractTileDanger(
  res: StepAnalysisResult,
  players: 3 | 4,
  oppRiichi?: boolean[],
): {
  dealIn: Record<string, number>;
  dangerPoints: Record<string, number>;
  byTileOpp: Record<string, number[][]>;
  tenpai: number[];
} {
  const td = res.tile_danger;
  const tenpai = estimateMiaiTenpaiFromTileDanger(res, players, oppRiichi);
  if (!td || !td.probs?.length) return { dealIn: {}, dangerPoints: {}, byTileOpp: {}, tenpai };
  const physMap = players === 3 ? PHYS_ROW_3P : PHYS_ROW_4P;
  const nOpp = td.opponents;
  const nCls = td.classes;
  const tiers = MIAI_POINT_TIERS.slice(0, Math.max(0, nCls - 1));
  const dealIn: Record<string, number> = {};
  const dangerPoints: Record<string, number> = {};
  const byTileOpp: Record<string, number[][]> = {};

  for (const [tile, row] of physMap.entries()) {
    if (row >= td.physical_tiles) continue;
    let safeProd = 1.0;
    let pSum = 0.0;
    let weightedPts = 0.0;
    const oppHists: number[][] = [];
    for (let o = 0; o < nOpp; o++) {
      const base = (row * nOpp + o) * nCls;
      const pSafe = Math.max(0, Math.min(1, td.probs[base] ?? 1));
      const pHit = Math.max(0, 1 - pSafe);
      safeProd *= 1 - pHit;
      pSum += pHit;
      let ptsNum = 0;
      const tierVals: number[] = [];
      for (let c = 1; c < nCls; c++) {
        const v = Math.max(0, Math.min(1, td.probs[base + c] ?? 0));
        ptsNum += v * (tiers[c - 1] ?? 8000);
        if (c <= 6) tierVals.push(Math.round(v * MIAI_HIST_UNIT));
      }
      while (tierVals.length < 6) tierVals.push(0);
      oppHists.push(tierVals);
      weightedPts += ptsNum;
    }
    byTileOpp[tile] = oppHists;
    const combined = Math.max(0, Math.min(1, 1 - safeProd));
    dealIn[tile] = Number(combined.toFixed(4));
    if (combined >= 0.005 && pSum > 1e-6) {
      const pts = Math.round(weightedPts / pSum / 100) * 100;
      if (pts >= 1000 && pts <= 48000) {
        dangerPoints[tile] = pts;
      }
    }
  }
  return { dealIn, dangerPoints, byTileOpp, tenpai };
}

function canonicalActionFromCandidate(
  cand: ActionCandidate,
  isReaction: boolean,
): { key: string; action: string; category: string; tsumogiri?: boolean; discardPai?: string } {
  const ev = cand.mjai;
  const label = String(cand.label || '');

  // Handle reach+dahai atomic candidates (keep held vs drawn discard separate like official Miai)
  const reachMatch = /^reach\+dahai\s+(\S+)/i.exec(label);
  if (reachMatch) {
    const pai = normTile(reachMatch[1]);
    const tsumogiri = /tsumogiri/i.test(label);
    return {
      key: `riichi:${pai}:${tsumogiri ? 't' : 'h'}`,
      action: `riichi:${pai}`,
      category: 'riichi',
      tsumogiri,
      discardPai: pai,
    };
  }

  if (!ev || ev.type === 'none') {
    return {
      key: isReaction ? 'skip' : 'none',
      action: isReaction ? 'skip' : 'none',
      category: isReaction ? 'call' : 'other',
    };
  }
  const et = String(ev.type);
  if (et === 'dahai') {
    const pai = normTile(ev.pai);
    const tsumogiri = Boolean(ev.tsumogiri);
    return {
      key: `dahai:${pai}:${tsumogiri ? 't' : 'h'}`,
      action: pai,
      category: 'discard',
      tsumogiri,
      discardPai: pai,
    };
  }
  if (et === 'reach') {
    return { key: 'riichi', action: 'riichi', category: 'riichi' };
  }
  if (et === 'chi') {
    const cons = Array.isArray(ev.consumed) ? (ev.consumed as string[]).map(normTile).join('') : '';
    return { key: `chi:${cons}`, action: `chi:${cons}`, category: 'call' };
  }
  if (et === 'pon') {
    const cons = Array.isArray(ev.consumed) ? (ev.consumed as string[]).map(normTile).join('') : '';
    return { key: `pon:${cons}`, action: `pon:${cons}`, category: 'call' };
  }
  if (et === 'daiminkan') {
    const pai = normTile(ev.pai);
    return { key: `kan:${pai}`, action: `kan:${pai}`, category: 'call' };
  }
  if (et === 'ankan') {
    const cons = Array.isArray(ev.consumed) ? (ev.consumed as string[]).map(normTile) : [];
    const pai = cons[0] || '';
    return { key: `ankan:${pai}`, action: `ankan:${pai}`, category: 'call' };
  }
  if (et === 'kakan') {
    const pai = normTile(ev.pai);
    return { key: `kakan:${pai}`, action: `kakan:${pai}`, category: 'call' };
  }
  if (et === 'kita' || et === 'nukidora') {
    return { key: 'kita', action: 'kita', category: 'kita' };
  }
  if (et === 'hora') {
    const isTsumo = Number(ev.actor ?? 0) === Number(ev.target ?? 0);
    return {
      key: isTsumo ? 'tsumo' : 'ron',
      action: isTsumo ? 'tsumo' : 'ron',
      category: 'agari',
    };
  }
  if (et === 'ryukyoku') {
    return { key: 'kyushu', action: 'kyushu', category: 'other' };
  }
  return { key: et, action: et, category: 'other' };
}

function buildCandidatesFromMikiri(
  res: StepAnalysisResult,
  players: 3 | 4,
  bot: string,
  isReaction: boolean,
  dealInMap: Record<string, number>,
  dangerPtsMap: Record<string, number>,
): {
  candidates: ReviewCandidate[];
  valuePt?: number;
  temperature?: number;
} {
  const topK = res.top_k || [];
  if (!topK.length) return { candidates: [] };

  let valueRaw: number | undefined;
  let valuePt: number | undefined;
  const temp = typeof res.temperature === 'number' && Number.isFinite(res.temperature) ? res.temperature : undefined;
  if (Array.isArray(res.value_probs) && res.value_probs.length > 1) {
    const nBins = res.value_probs.length;
    let sum = 0;
    for (let i = 0; i < nBins; i++) {
      const supp = -6 + (15 * i) / (nBins - 1);
      sum += res.value_probs[i] * supp;
    }
    valueRaw = sum;
    valuePt = Number((sum * ptPerUnit(players, bot)).toFixed(3));
  }

  // Group identical actions (e.g. tedashi vs tsumogiri of the same tile)
  const grouped = new Map<
    string,
    {
      action: string;
      category: string;
      prob: number;
      maxLogit: number;
      tsumogiri?: boolean;
      discardPai?: string;
      outcomeWeighted: number[] | null;
      outcomeCount: number;
      outcomeUnweighted: number[] | null;
    }
  >();

  for (const cand of topK) {
    const info = canonicalActionFromCandidate(cand, isReaction);
    const hasOut = Array.isArray(cand.outcome) && cand.outcome.length >= 18;
    const prev = grouped.get(info.key);
    if (!prev) {
      grouped.set(info.key, {
        action: info.action,
        category: info.category,
        prob: cand.prob,
        maxLogit: cand.logit,
        tsumogiri: info.tsumogiri,
        discardPai: info.discardPai,
        outcomeWeighted: hasOut ? cand.outcome!.slice(0, 18).map((v) => v * cand.prob) : null,
        outcomeUnweighted: hasOut ? cand.outcome!.slice(0, 18) : null,
        outcomeCount: hasOut ? 1 : 0,
      });
    } else {
      prev.prob += cand.prob;
      if (cand.logit > prev.maxLogit) {
        prev.maxLogit = cand.logit;
        prev.tsumogiri = info.tsumogiri;
      }
      if (hasOut) {
        if (!prev.outcomeWeighted) {
          prev.outcomeWeighted = cand.outcome!.slice(0, 18).map((v) => v * cand.prob);
          prev.outcomeUnweighted = cand.outcome!.slice(0, 18);
          prev.outcomeCount = 1;
        } else {
          for (let k = 0; k < 18; k++) {
            prev.outcomeWeighted[k] += cand.outcome![k] * cand.prob;
            prev.outcomeUnweighted![k] += cand.outcome![k];
          }
          prev.outcomeCount += 1;
        }
      }
    }
  }

  const arr = Array.from(grouped.values()).sort((a, b) => b.prob - a.prob || b.maxLogit - a.maxLogit);
  const best = arr[0];
  const bestProb = Math.max(best.prob, 1e-9);
  const bestLogit = best.maxLogit;
  const ptScale = ptPerUnit(players, bot);

  const candidates: ReviewCandidate[] = arr.map((item, idx) => {
    const logitGap = idx === 0 ? 0 : Math.max(0, bestLogit - item.maxLogit);
    const { evLoss } = probToLosses(bestProb, item.prob, idx === 0, logitGap);
    const ptLoss =
      temp !== undefined ? Number((temp * logitGap * ptScale).toFixed(4)) : undefined;
    const c: ReviewCandidate = {
      action: item.action,
      ev: Number((-evLoss).toFixed(5)),
      loss: evLoss,
      prob: Number(Math.max(0, Math.min(1, item.prob)).toFixed(4)),
      logit_gap: Number(logitGap.toFixed(5)),
    };
    if (ptLoss !== undefined) c.pt_loss = ptLoss;
    if (item.tsumogiri !== undefined) c.tsumogiri = item.tsumogiri;
    if (item.discardPai) {
      if (dealInMap[item.discardPai] !== undefined) c.deal_in = dealInMap[item.discardPai];
      if (dangerPtsMap[item.discardPai] !== undefined) c.danger_points = dangerPtsMap[item.discardPai];
    }
    if (item.outcomeWeighted && item.outcomeCount > 0) {
      const denom = item.prob > 1e-9 ? item.prob : item.outcomeCount;
      const src = item.prob > 1e-9 ? item.outcomeWeighted : item.outcomeUnweighted!;
      c.outcome18 = src.map((v) => Math.max(0, Math.min(MIAI_HIST_UNIT, Math.round((v / denom) * MIAI_HIST_UNIT))));
    }
    return c;
  });

  return { candidates, valuePt, temperature: temp };
}

const REACTION_PRIORITY: Record<string, number> = {
  hora: 3,
  ron: 3,
  pon: 2,
  daiminkan: 2,
  kan: 2,
  chi: 1,
};

function candidateReactionPriority(action: string): number {
  if (action === 'ron') return 3;
  if (action.startsWith('pon:') || action.startsWith('kan:')) return 2;
  if (action.startsWith('chi:')) return 1;
  return 0;
}

function actualActionFromEvents(
  events: MjaiEvent[],
  atIdx: number,
  seat: number,
  isReaction: boolean,
  legalCandidates?: ReviewCandidate[],
): {
  action: string;
  category: string;
  tsumogiri?: boolean;
  answerIdx: number | null;
  ledToDealIn: boolean;
} {
  let answerIdx: number | null = null;
  let action = isReaction ? 'skip' : 'none';
  let category = isReaction ? 'call' : 'other';
  let tsumogiri: boolean | undefined;

  for (let i = atIdx + 1; i < events.length; i++) {
    const ev = events[i];
    const et = ev.type;
    if (et === 'dora' || et === 'reach_accepted') continue;
    if (et === 'end_kyoku' || et === 'ryukyoku') break;

    if (!isReaction) {
      if (Number(ev.actor ?? -1) === seat) {
        if (et === 'reach') {
          // Pair with the following dahai
          const next = events[i + 1];
          if (next?.type === 'dahai' && Number(next.actor ?? -1) === seat) {
            action = `riichi:${normTile(next.pai)}`;
            category = 'riichi';
            tsumogiri = Boolean(next.tsumogiri);
            answerIdx = i + 1;
            break;
          }
        }
        if (et === 'dahai') {
          action = normTile(ev.pai);
          category = 'discard';
          tsumogiri = Boolean(ev.tsumogiri);
          answerIdx = i;
          break;
        }
        if (et === 'ankan') {
          const cons = (ev.consumed || []).map(normTile);
          action = `ankan:${cons[0] || ''}`;
          category = 'call';
          answerIdx = i;
          break;
        }
        if (et === 'kakan') {
          action = `kakan:${normTile(ev.pai)}`;
          category = 'call';
          answerIdx = i;
          break;
        }
        if (et === 'kita' || et === 'nukidora') {
          action = 'kita';
          category = 'kita';
          answerIdx = i;
          break;
        }
        if (et === 'hora') {
          action = 'tsumo';
          category = 'agari';
          answerIdx = i;
          break;
        }
      }
      break;
    } else {
      // Reaction window after opponent's discard / kakan / ankan / kita.
      // Scan ALL consecutive `hora` events first so double/triple ron (Hololive Mahjong allows
      // triple ron!) never mistakes seat 2/3's ron for a pass/override.
      if (et === 'hora') {
        let sawSeatHora = false;
        let j = i;
        while (j < events.length && events[j].type === 'hora') {
          if (Number(events[j].actor ?? -1) === seat) {
            action = 'ron';
            category = 'agari';
            answerIdx = j;
            sawSeatHora = true;
            break;
          }
          j++;
        }
        if (sawSeatHora) break;

        // Another seat(s) won by ron; check if their higher-priority claim overrode our legal claims
        if (legalCandidates?.length) {
          const claimPris = legalCandidates
            .map((c) => candidateReactionPriority(c.action))
            .filter((p) => p > 0);
          if (claimPris.some((p) => p < REACTION_PRIORITY.hora)) {
            action = 'none';
            category = 'other';
            break;
          }
        }
        action = 'skip';
        category = 'call';
        break;
      }
      if ((et === 'chi' || et === 'pon' || et === 'daiminkan') && Number(ev.actor ?? -1) === seat) {
        const cons = (ev.consumed || []).map(normTile).join('');
        action = et === 'daiminkan' ? `kan:${normTile(ev.pai)}` : `${et}:${cons}`;
        category = 'call';
        answerIdx = i;
        break;
      }
      if (et === 'tsumo' || et === 'chi' || et === 'pon' || et === 'daiminkan') {
        // Check if another player's higher-priority claim overrode one of our legal claims (matching official Miai review.py)
        const observedPri = REACTION_PRIORITY[et] ?? 0;
        if (observedPri > 0 && legalCandidates?.length) {
          const claimPris = legalCandidates
            .map((c) => candidateReactionPriority(c.action))
            .filter((p) => p > 0);
          if (claimPris.some((p) => p < observedPri)) {
            action = 'none';
            category = 'other';
            break;
          }
        }
        // Window closed -> seat passed
        action = 'skip';
        category = 'call';
        break;
      }
    }
  }

  // Check if discard directly dealt into ron
  let ledToDealIn = false;
  if (answerIdx !== null && (category === 'discard' || category === 'riichi')) {
    for (let j = answerIdx + 1; j < Math.min(events.length, answerIdx + 5); j++) {
      const nxt = events[j];
      if (nxt.type === 'hora' && Number(nxt.target ?? -1) === seat && Number(nxt.actor ?? -1) !== seat) {
        ledToDealIn = true;
        break;
      }
      if (nxt.type === 'tsumo' || nxt.type === 'chi' || nxt.type === 'pon' || nxt.type === 'daiminkan') {
        break;
      }
    }
  }

  return { action, category, tsumogiri, answerIdx, ledToDealIn };
}

function replayRoundSnapshots(events: MjaiEvent[], players: 3 | 4) {
  const hands: string[][] = Array.from({ length: players }, () => []);
  const drawn: (string | null)[] = new Array(players).fill(null);
  const melds: unknown[][] = Array.from({ length: players }, () => []);
  const riichi = new Array<boolean>(players).fill(false);
  const scores = new Array<number>(players).fill(players === 3 ? 35000 : 25000);
  const dora: string[] = [];
  const turns = new Array<number>(players).fill(0);
  let remaining = players === 3 ? 55 : 70;

  return events.map((ev) => {
    const et = ev.type;
    if (et === 'start_kyoku') {
      dora.length = 0;
      if (ev.dora_marker) dora.push(normTile(ev.dora_marker));
      for (let s = 0; s < players; s++) {
        hands[s] = Array.isArray(ev.tehais?.[s]) ? ev.tehais![s].map(normTile) : [];
        drawn[s] = null;
        melds[s] = [];
        riichi[s] = false;
        scores[s] = Number(ev.scores?.[s] ?? scores[s]);
        turns[s] = 0;
      }
      remaining = players === 3 ? 55 : 70;
    } else if (et === 'tsumo') {
      const a = Number(ev.actor ?? -1);
      if (a >= 0 && a < players) {
        const pai = normTile(ev.pai);
        hands[a].push(pai);
        drawn[a] = pai;
        turns[a] += 1;
        remaining = Math.max(0, remaining - 1);
      }
    } else if (et === 'dahai') {
      const a = Number(ev.actor ?? -1);
      if (a >= 0 && a < players) {
        const pai = normTile(ev.pai);
        const idx = hands[a].indexOf(pai);
        if (idx >= 0) hands[a].splice(idx, 1);
        drawn[a] = null;
      }
    } else if (et === 'chi' || et === 'pon' || et === 'daiminkan' || et === 'ankan') {
      const a = Number(ev.actor ?? -1);
      if (a >= 0 && a < players) {
        const cons = (ev.consumed || []).map(normTile);
        for (const c of cons) {
          const idx = hands[a].indexOf(c);
          if (idx >= 0) hands[a].splice(idx, 1);
        }
        melds[a].push({ type: et, pai: ev.pai, consumed: cons });
        drawn[a] = null;
      }
    } else if (et === 'kakan') {
      const a = Number(ev.actor ?? -1);
      if (a >= 0 && a < players) {
        const idx = hands[a].indexOf(normTile(ev.pai));
        if (idx >= 0) hands[a].splice(idx, 1);
        drawn[a] = null;
      }
    } else if (et === 'kita' || et === 'nukidora') {
      const a = Number(ev.actor ?? -1);
      if (a >= 0 && a < players) {
        const idx = hands[a].indexOf('N');
        if (idx >= 0) hands[a].splice(idx, 1);
        drawn[a] = null;
      }
    } else if (et === 'reach_accepted') {
      const a = Number(ev.actor ?? -1);
      if (a >= 0 && a < players) {
        riichi[a] = true;
        scores[a] -= 1000;
      }
    } else if (et === 'dora' && ev.dora_marker) {
      dora.push(normTile(ev.dora_marker));
    }

    return {
      hands: hands.map((h) => sortMjaiTiles(h)),
      drawn: [...drawn],
      melds: melds.map((m) => [...m]),
      riichi: [...riichi],
      scores: [...scores],
      dora: [...dora],
      turns: [...turns],
      remaining,
    };
  });
}

export interface RunMiaiReviewOptions {
  paipu: ParsedPaipu;
  modelId?: string;
  modelBytes: Uint8Array;
  bot: string; // 'B' | 'A' | 'C' | 'H'
  modelVersion: string; // e.g. 'miai-b', 'miai-3p-b'
  seatsToAnalyze?: number[]; // default: all seats [0..pnum-1]
  backend?: 'auto' | 'webgpu' | 'wasm';
  onProgress?: (p: ReviewProgress) => void;
}

type RoundSnap = ReturnType<typeof replayRoundSnapshots>[number];

export function buildDecisionFromMiaiStep(params: {
  stepRes: StepAnalysisResult;
  rawEvents: MjaiEvent[];
  adaptedEvents: MjaiEvent[];
  adaptedToRawIdx?: number[];
  evIdx: number;
  seat: number;
  players: 3 | 4;
  mode: GameMode;
  bot: string;
  oya: number;
  isAllLast: boolean;
  snaps: RoundSnap[];
  onOutsideRules?: () => void;
}): ReviewDecision | null {
  const {
    stepRes,
    adaptedEvents,
    adaptedToRawIdx,
    evIdx,
    seat,
    players,
    mode,
    bot,
    oya,
    isAllLast,
    snaps,
    onOutsideRules,
  } = params;
  if (!stepRes.acted || !stepRes.top_k?.length) return null;
  const ev = adaptedEvents[evIdx];
  if (!ev) return null;

  const isReaction =
    (ev.type === 'dahai' || ev.type === 'kakan' || ev.type === 'ankan' || ev.type === 'kita') &&
    Number(ev.actor ?? -1) !== seat;

  const rawEvIdxForSnap = adaptedToRawIdx ? (adaptedToRawIdx[evIdx] ?? evIdx) : evIdx;
  const snapForDanger = snaps[rawEvIdxForSnap] ?? snaps[snaps.length - 1];
  const oppRiichi = Array.from({ length: players - 1 }, (_, o) =>
    Boolean(snapForDanger?.riichi[(seat + 1 + o) % players]),
  );

  const { dealIn, dangerPoints, byTileOpp, tenpai } = extractTileDanger(stepRes, players, oppRiichi);
  const { candidates, valuePt, temperature } = buildCandidatesFromMikiri(
    stepRes,
    players,
    bot,
    isReaction,
    dealIn,
    dangerPoints,
  );
  if (!candidates.length) return null;

  // Match against `adaptedEvents` so excess-red demotions & nagashi normalizations stay consistent.
  const actual = actualActionFromEvents(adaptedEvents, evIdx, seat, isReaction, candidates);
  if (actual.action === 'none') return null;

  let matchedIdx = candidates.findIndex(
    (c) =>
      c.action === actual.action &&
      (actual.tsumogiri === undefined || c.tsumogiri === undefined || c.tsumogiri === actual.tsumogiri),
  );
  if (matchedIdx < 0) {
    matchedIdx = candidates.findIndex((c) => c.action === actual.action);
  }
  if (matchedIdx < 0) {
    // Plain-tile fallback when red-five demotion differed (e.g. `5pr` vs `5p` or `riichi:5pr` vs `riichi:5p`)
    const plainAct = actual.action.startsWith('riichi:')
      ? `riichi:${plainTileCode(actual.action.slice(7))}`
      : plainTileCode(actual.action);
    if (plainAct !== actual.action) {
      matchedIdx = candidates.findIndex((c) => c.action === plainAct);
    }
  }
  if (matchedIdx < 0) {
    // Out-of-rule custom move (e.g. kuikae, riichi at <P live wall, kokushi ankan chankan):
    // skip grading instead of falsely penalizing as a 0% blunder (matches holo-tracker miai_adapter.py).
    onOutsideRules?.();
    return null;
  }

  const bestC = candidates[0];
  const actualC = candidates[matchedIdx];
  const actualRank = matchedIdx + 1;
  const actualProb = actualC.prob;
  const { evLoss, normLoss: rawNormLoss } = probToLosses(
    bestC.prob,
    actualProb,
    actualRank === 1,
    actualC.logit_gap ?? null,
  );
  const normLoss =
    actualRank === 1
      ? 0
      : typeof actualC.pt_loss === 'number' && Number.isFinite(actualC.pt_loss)
        ? Number((Math.max(0, actualC.pt_loss) * MIAI_PT_NORM_SCALE).toFixed(6))
        : rawNormLoss;
  const severity = classifySeverity(evLoss, mode, {
    actualRank,
    prob: actualProb,
    ptLoss: actualC.pt_loss,
    ledToDealIn: actual.ledToDealIn,
    metricType: 'prob',
    engine: 'miai',
  });

  const rawEvIdx = adaptedToRawIdx ? (adaptedToRawIdx[evIdx] ?? evIdx) : evIdx;
  const rawAnswerIdx =
    actual.answerIdx !== null
      ? adaptedToRawIdx
        ? (adaptedToRawIdx[actual.answerIdx] ?? actual.answerIdx)
        : actual.answerIdx
      : rawEvIdx;

  const snap = snaps[rawEvIdx] ?? snaps[snaps.length - 1];
  const facingRiichi = snap.riichi.some((r, s) => r && s !== seat);
  const handDealIn: Record<string, number> = {};
  const handDangerPts: Record<string, number> = {};
  const miaiDefense: Record<string, number[][]> = {};
  if (!isReaction) {
    for (const ht of snap.hands[seat]) {
      if (dealIn[ht] !== undefined) handDealIn[ht] = dealIn[ht];
      if (dangerPoints[ht] !== undefined) handDangerPts[ht] = dangerPoints[ht];
      if (byTileOpp[ht] !== undefined && !miaiDefense[ht]) miaiDefense[ht] = byTileOpp[ht];
    }
  }

  // Keep top 10 candidates plus the actual played candidate if ranked lower
  const savedCandidates = candidates.slice(0, 10);
  if (matchedIdx >= 10) savedCandidates.push(actualC);

  const dec: ReviewDecision = {
    step_idx: rawAnswerIdx,
    turn: Math.max(1, snap.turns[seat] || 1),
    seat,
    category: actual.category,
    actual: actual.action,
    best: bestC.action,
    best_ev: 0,
    actual_ev: Number((-evLoss).toFixed(5)),
    ev_loss: evLoss,
    norm_loss: normLoss,
    pt_loss: actualC.pt_loss,
    prob: actualProb,
    best_prob: bestC.prob,
    actual_rank: actualRank,
    severity,
    logit_gap: actualC.logit_gap,
    value_pt: valuePt,
    temperature,
    facing_riichi: facingRiichi,
    is_oya: seat === oya,
    is_all_last: isAllLast,
    led_to_deal_in: actual.ledToDealIn,
    actual_tsumogiri: actual.tsumogiri,
    best_tsumogiri: bestC.tsumogiri,
    candidates: savedCandidates,
    context: {
      hand: snap.hands[seat],
      drawn: snap.drawn[seat],
      melds: snap.melds[seat],
      dora: snap.dora,
      scores: snap.scores,
      riichi_seats: snap.riichi
        .map((r, s) => (r ? s : -1))
        .filter((s) => s >= 0),
      remaining: snap.remaining,
    },
  };
  if (isReaction) {
    dec.trigger_event_idx = rawEvIdx;
    dec.trigger_pai = normTile(ev.pai);
    dec.trigger_actor = Number(ev.actor ?? 0);
  }
  if (tenpai.length === players - 1) dec.tenpai = tenpai;
  if (Object.keys(handDealIn).length) dec.hand_deal_in = handDealIn;
  if (Object.keys(handDangerPts).length) dec.hand_danger_points = handDangerPts;
  if (Object.keys(miaiDefense).length) dec.miai_defense = miaiDefense;
  if (actualC.deal_in !== undefined) dec.deal_in = actualC.deal_in;
  if (actualC.danger_points !== undefined) dec.danger_points = actualC.danger_points;
  return dec;
}

export async function runMiaiReview(opts: RunMiaiReviewOptions): Promise<ReviewResultV1> {
  const { paipu, modelBytes, bot, modelVersion, onProgress } = opts;
  const players: 3 | 4 = paipu.mode === '3p' ? 3 : 4;
  const eastOnly = paipu.round_type === 2 || paipu.round_type === 1;
  const targetSeats =
    opts.seatsToAnalyze && opts.seatsToAnalyze.length > 0
      ? opts.seatsToAnalyze
      : Array.from({ length: players }, (_, i) => i);

  const roundsOut: ReviewRound[] = paipu.rounds.map((r) => ({
    ...r,
    decisions: [],
  }));
  const allLastNo = eastOnly ? players - 1 : 4 + players - 1;

  const adaptedResults = paipu.rounds.map((r) => adaptRoundEventsForMiai(r.events, players));
  const adaptedByRound = adaptedResults.map((a) => a.events);
  const idxMapByRound = adaptedResults.map((a) => a.adaptedToRawIdx);
  const roundFlags = adaptedResults.map((a) => a.flags);
  const snapsByRound = paipu.rounds.map((r) => replayRoundSnapshots(r.events, players));

  // Fast path on Android APK & Windows Desktop: native C++ with round batching + multi-threading.
  const useNativeMikiri =
    Boolean(opts.modelId) && (opts.backend ?? 'auto') === 'auto' && isNativeMikiriAvailable();

  if (useNativeMikiri && opts.modelId) {
    let outsideRulesCount = 0;
    try {
      onProgress?.({
        stage: 'loading_model',
        completed: 0,
        total: Math.max(1, paipu.rounds.length * targetSeats.length),
        detail: `Miai ${bot} · 네이티브 모델 준비 중…`,
      });

      const nativeMeta = await runNativeAndroidMiaiReview({
        modelId: opts.modelId,
        modelBytes,
        bot,
        eastOnly,
        topK: 64,
        seats: targetSeats,
        roundsEvents: adaptedByRound,
        onChunk: ({ roundIdx, seat, steps }) => {
          const rnd = paipu.rounds[roundIdx];
          if (!rnd) return;
          const adaptedEvents = adaptedByRound[roundIdx];
          const adaptedToRawIdx = idxMapByRound[roundIdx];
          const snaps = snapsByRound[roundIdx];
          const isAllLast = rnd.round_no >= allLastNo;
          for (const item of steps) {
            const dec = buildDecisionFromMiaiStep({
              stepRes: item.step,
              rawEvents: rnd.events,
              adaptedEvents,
              adaptedToRawIdx,
              evIdx: item.ev_idx,
              seat,
              players,
              mode: paipu.mode,
              bot,
              oya: rnd.oya,
              isAllLast,
              snaps,
              onOutsideRules: () => {
                outsideRulesCount++;
              },
            });
            if (dec && isDecisionAtOrAfterReviewStart(dec, rnd.review_start_step)) {
              roundsOut[roundIdx].decisions.push(dec);
            }
          }
        },
        onProgress: (p) =>
          onProgress?.({
            stage: 'analyzing',
            completed: p.completed,
            total: Math.max(1, p.total),
            detail: p.detail,
          }),
      });

      for (const r of roundsOut) {
        r.decisions.sort((a, b) => a.step_idx - b.step_idx || a.seat - b.seat);
      }

      const ruleNotes = buildRuleNotesFromAdaptation({
        engine: 'miai',
        akaFlag: paipu.aka_flag,
        roundFlags,
        outsideRulesCount,
      });

      const result: ReviewResultV1 = {
        schema_version: 1,
        metric_type: 'prob',
        paipu_id: paipu.paipu_id,
        source_name: paipu.source_name,
        paipu_url: paipu.paipu_url,
        rule_disp: paipu.rule_disp,
        title_disp: paipu.title_disp,
        mode: paipu.mode,
        room_code: 0,
        round_type: paipu.round_type,
        start_at: Math.floor(Date.now() / 1000),
        game_time_ms: paipu.game_time_ms,
        model_version: modelVersion,
        engine: 'miai',
        backend_used: isDesktopNativeApp()
          ? `${getDesktopPlatform()}-native-${(nativeMeta.isa || 'cpu').toLowerCase()}`
          : 'android-native-neon',
        seats: paipu.seats,
        rounds: roundsOut,
      };
      if (ruleNotes.length) result.rule_notes = ruleNotes;
      result.seat_summaries = summarizeReviewSeats(result);
      return result;
    } catch (nativeErr) {
      // Reset any partial decisions and fall back cleanly to WebGPU/WASM
      for (const r of roundsOut) r.decisions = [];
      console.warn('[miaiRunner] Native JNI failed, falling back to WebGPU/WASM:', nativeErr);
    }
  }

  const totalSteps = adaptedByRound.reduce((acc, evs) => acc + evs.length, 0) * targetSeats.length;
  let completedSteps = 0;
  let backendUsed = 'wasm';
  let outsideRulesCount = 0;

  const wasmUrl = new URL('/mikiri/mikiri.mjs', window.location.origin).href;
  const wgslUrl = new URL('/mikiri/wgsl/mikiri_v1.wgsl', window.location.origin).href;

  // Reuse ONE Mikiri worker + WebGPU device + compiled shaders + uploaded weights across all seats!
  // Re-creating 4 WebGPU devices per hanchan was both 4x slower to init and a primary trigger of
  // WebGPU VRAM exhaustion -> silent CPU WASM fallback on subsequent reviews.
  onProgress?.({
    stage: 'loading_model',
    completed: 0,
    total: Math.max(1, totalSteps),
    detail: `Miai ${bot} · 모델 초기화 중…`,
  });

  const client = await MikiriClient.create({
    modelBytes,
    wasmUrl,
    wgslUrl,
    transport: createMikiriWorkerTransport(),
    seat: targetSeats[0],
    eastOnly,
    bot,
    topK: 64,
    backend: opts.backend ?? 'auto',
  });
  backendUsed = client.backend;

  try {
    for (let sIdx = 0; sIdx < targetSeats.length; sIdx++) {
      const seat = targetSeats[sIdx];
      if (sIdx > 0) {
        await client.reconfigureSession({ seat, eastOnly, bot, topK: 64 });
      }
      await client.feed({ type: 'start_game' }, { withOutcome: false });

      for (let rIdx = 0; rIdx < paipu.rounds.length; rIdx++) {
        const rnd = paipu.rounds[rIdx];
        const adaptedEvents = adaptedByRound[rIdx];
        const adaptedToRawIdx = idxMapByRound[rIdx];
        const snaps = snapsByRound[rIdx];
        const isAllLast = rnd.round_no >= allLastNo;
        const roundStartCompleted = completedSteps;

        await client.resetHand();

        // Batch the entire round inside the worker (1 postMessage per round instead of ~2,000 per seat),
        // preventing main-thread / background-tab throttling from stalling multi-round reviews.
        const privEvents = adaptedEvents.map((ev) => makePrivateEvent(ev, seat, players));
        const stepResults = await client.analyzeLog(privEvents, {
          withOutcome: true,
          skipErrors: true,
          onProgress: (doneInRound) => {
            completedSteps = roundStartCompleted + doneInRound;
            onProgress?.({
              stage: 'analyzing',
              completed: completedSteps,
              total: Math.max(1, totalSteps),
              detail: `Miai ${bot} · ${backendUsed.toUpperCase()} · 시점 ${seat + 1}/${players} · ${rIdx + 1}/${paipu.rounds.length}국`,
            });
          },
        });
        completedSteps = roundStartCompleted + adaptedEvents.length;

        for (let evIdx = 0; evIdx < stepResults.length; evIdx++) {
          const stepRes = stepResults[evIdx];
          if (!stepRes || !stepRes.acted) continue;
          const dec = buildDecisionFromMiaiStep({
            stepRes,
            rawEvents: rnd.events,
            adaptedEvents,
            adaptedToRawIdx,
            evIdx,
            seat,
            players,
            mode: paipu.mode,
            bot,
            oya: rnd.oya,
            isAllLast,
            snaps,
            onOutsideRules: () => {
              outsideRulesCount++;
            },
          });
          if (dec && isDecisionAtOrAfterReviewStart(dec, rnd.review_start_step)) {
            roundsOut[rIdx].decisions.push(dec);
          }
        }
      }
    }
  } finally {
    await client.close();
  }

  for (const r of roundsOut) {
    r.decisions.sort((a, b) => a.step_idx - b.step_idx || a.seat - b.seat);
  }

  const ruleNotes = buildRuleNotesFromAdaptation({
    engine: 'miai',
    akaFlag: paipu.aka_flag,
    roundFlags,
    outsideRulesCount,
  });

  const result: ReviewResultV1 = {
    schema_version: 1,
    metric_type: 'prob',
    paipu_id: paipu.paipu_id,
    source_name: paipu.source_name,
    paipu_url: paipu.paipu_url,
    rule_disp: paipu.rule_disp,
    title_disp: paipu.title_disp,
    mode: paipu.mode,
    room_code: 0,
    round_type: paipu.round_type,
    start_at: Math.floor(Date.now() / 1000),
    game_time_ms: paipu.game_time_ms,
    model_version: modelVersion,
    engine: 'miai',
    backend_used: backendUsed,
    seats: paipu.seats,
    rounds: roundsOut,
  };
  if (ruleNotes.length) result.rule_notes = ruleNotes;
  result.seat_summaries = summarizeReviewSeats(result);
  return result;
}

export async function runMiaiWhatIf(
  req: WhatIfRequest,
  modelBytes: Uint8Array,
  bot: string,
  modelId?: string,
): Promise<WhatIfResponse> {
  const t0 = performance.now();
  const players: 3 | 4 = req.mode === '3p' ? 3 : 4;
  const effEdits: Record<string, unknown> = req.edits ? { ...req.edits } : {};
  if (!Object.keys(effEdits).length && req.old_tile && req.new_tile) {
    effEdits.hand = [{ old_tile: req.old_tile, new_tile: req.new_tile }];
  }

  const adapted = adaptWhatIfPrefix(req.events, players, req.step_idx);
  const { prefix, before, after } = mutateEventsForBoardEdit(adapted.events, {
    seat: req.seat,
    stepIdx: adapted.stepIdx,
    edits: effEdits,
    roundType: req.round_type,
    pnum: players,
  });

  let lastRes: StepAnalysisResult | null = null;
  if (modelId && isNativeMikiriAvailable()) {
    try {
      lastRes = await runNativeAndroidMiaiWhatIf({
        modelId,
        modelBytes,
        seat: req.seat,
        eastOnly: req.round_type === 2 || req.round_type === 1,
        bot,
        topK: 64,
        events: prefix,
      });
    } catch (nativeErr) {
      console.warn('[miaiRunner] Native What-If failed, falling back to WebGPU/WASM:', nativeErr);
      lastRes = null;
    }
  }

  if (!lastRes) {
    const wasmUrl = new URL('/mikiri/mikiri.mjs', window.location.origin).href;
    const wgslUrl = new URL('/mikiri/wgsl/mikiri_v1.wgsl', window.location.origin).href;

    const client = await MikiriClient.create({
      modelBytes,
      wasmUrl,
      wgslUrl,
      transport: createMikiriWorkerTransport(),
      seat: req.seat,
      eastOnly: req.round_type === 2 || req.round_type === 1,
      bot,
      topK: 64,
      backend: 'auto',
    });

    try {
      await client.feed({ type: 'start_game' }, { withOutcome: false });
      for (let i = 0; i < prefix.length; i++) {
        const privEv = makePrivateEvent(prefix[i], req.seat, players);
        lastRes = await client.feed(privEv, { withOutcome: i === prefix.length - 1 });
      }
    } finally {
      await client.close();
    }
  }

  if (!lastRes || !lastRes.acted || !lastRes.top_k?.length) {
    throw new Error('편집된 국면에서 선택 가능한 합법 타패/행동이 없습니다.');
  }

  const lastEv = prefix[prefix.length - 1];
  const isReaction =
    (lastEv.type === 'dahai' || lastEv.type === 'kakan' || lastEv.type === 'ankan' || lastEv.type === 'kita') &&
    Number(lastEv.actor ?? -1) !== req.seat;

  const riichiFlags = new Array<boolean>(players).fill(false);
  for (const pev of prefix) {
    if (pev.type === 'reach' || pev.type === 'reach_accepted') {
      const a = Number(pev.actor ?? -1);
      if (a >= 0 && a < players) riichiFlags[a] = true;
    }
  }
  const oppRiichi = Array.from({ length: players - 1 }, (_, o) => riichiFlags[(req.seat + 1 + o) % players]);

  const { dealIn, dangerPoints, byTileOpp, tenpai } = extractTileDanger(lastRes, players, oppRiichi);
  const { candidates, valuePt, temperature } = buildCandidatesFromMikiri(
    lastRes,
    players,
    bot,
    isReaction,
    dealIn,
    dangerPoints,
  );

  const handDealIn: Record<string, number> = {};
  const handDangerPts: Record<string, number> = {};
  const miaiDefense: Record<string, number[][]> = {};
  if (!isReaction) {
    for (const ht of after.hands[req.seat]) {
      if (dealIn[ht] !== undefined) handDealIn[ht] = dealIn[ht];
      if (dangerPoints[ht] !== undefined) handDangerPts[ht] = dangerPoints[ht];
      if (byTileOpp[ht] !== undefined && !miaiDefense[ht]) miaiDefense[ht] = byTileOpp[ht];
    }
  }

  return {
    ok: true,
    model_version: req.model_version,
    metric_type: 'prob',
    elapsed_ms: Math.round(performance.now() - t0),
    best: candidates[0]?.action ?? '',
    swapped_hand: after.hands[req.seat] ?? [],
    drawn: after.drawn[req.seat] ?? null,
    dora: after.dora,
    scores: after.scores,
    honba: after.honba,
    kyotaku: after.kyotaku,
    rivers: after.rivers,
    melds: after.melds,
    before: before as unknown as Record<string, unknown>,
    after: after as unknown as Record<string, unknown>,
    candidates: candidates.slice(0, 10),
    tenpai: tenpai.length === players - 1 ? tenpai : undefined,
    hand_deal_in: Object.keys(handDealIn).length ? handDealIn : undefined,
    hand_danger_points: Object.keys(handDangerPts).length ? handDangerPts : undefined,
    miai_defense: Object.keys(miaiDefense).length ? miaiDefense : undefined,
    value_pt: valuePt,
    temperature,
  };
}
