import { sortMjaiTiles } from './boardEdit.ts';
import { detectPlatform, type PlatformId } from './analytics.ts';
import { effectiveDecisionSeverity } from './summary.ts';
import type { EngineKind, GameMode, ReviewDecision, SeverityLevel } from './types.ts';
import type { StoredReviewRecord } from '../storage/reviewLibrary.ts';
import { matchesUserNickname } from '../storage/userProfile.ts';

export interface BlunderEntry {
  key: string;
  reviewId: string;
  paipuId: string;
  sourceName: string;
  platform: PlatformId;
  mode: GameMode;
  engine: EngineKind;
  modelVersion: string;
  roundIdx: number;
  roundNo: number;
  honba: number;
  seat: number;
  seatName: string;
  stepIdx: number;
  turn: number;
  category: string;
  actual: string;
  best: string;
  severity: SeverityLevel;
  evLoss: number;
  normLoss: number;
  prob: number;
  bestProb: number;
  ledToDealIn: boolean;
  facingRiichi: boolean;
  isOya: boolean;
  isAllLast: boolean;
  hasRiichiOption: boolean;
  hasTenpaiBreakOption: boolean;
  isRiichiKeep: boolean;
  isTenpaiFuro: boolean;
  isCallScene: boolean;
  hand: string[];
  drawn: string | null;
  dora: string[];
  consensusModels: string[];
  createdAt: number;
}

export interface BlunderFilter {
  nicknames: string[];
  onlyMyNicknames: boolean;
  mode: 'all' | '4p' | '3p';
  severity: 'all' | 'major' | 'consensus';
  sort: 'recent' | 'loss';
}

export type QuizCategoryFilter =
  | 'all'
  | 'discard'
  | 'call'
  | 'riichi'
  | 'riichi_keep'
  | 'tenpai_furo'
  | 'agari'
  | 'kita';

export type QuizSituationFilter =
  | 'all'
  | 'facing_riichi'
  | 'deal_in'
  | 'defense'
  | 'all_last';

export type QuizTurnStageFilter = 'all' | 'early' | 'mid' | 'late';

export type QuizSeverityFilter = 'any' | 'minor' | 'bad' | 'major' | 'consensus';

export interface QuizDeckFilter {
  source: 'all' | 'mine' | 'bookmarks';
  nicknames: string[];
  bookmarkKeys?: Set<string>;
  mode: 'all' | '4p' | '3p';
  severity: QuizSeverityFilter;
  category: QuizCategoryFilter;
  situation: QuizSituationFilter;
  turnStage: QuizTurnStageFilter;
  modelVersion: string;
  paipuId: string;
  paipuIds?: Set<string>;
  includeTenpaiBreak?: boolean;
  sort: 'random' | 'loss' | 'recent';
}

const SEV_RANK: Record<SeverityLevel, number> = {
  critical: 4,
  major: 3,
  bad: 2,
  minor: 1,
  match: 0,
};

const WIND_CHARS = ['동', '남', '서', '북'] as const;

export function formatRoundLabel(roundNo: number, honba: number): string {
  const w = WIND_CHARS[Math.floor(roundNo / 4) % 4] ?? '동';
  const k = (roundNo % 4) + 1;
  return honba > 0 ? `${w}${k}국 ${honba}본장` : `${w}${k}국`;
}

function isBlunderSeverity(sev: SeverityLevel | undefined): sev is SeverityLevel {
  return sev === 'bad' || sev === 'major' || sev === 'critical';
}

function isCallAction(act: string): boolean {
  const s = String(act || '').toLowerCase();
  return (
    s === 'skip' ||
    s === 'pass' ||
    s.startsWith('chi') ||
    s.startsWith('pon') ||
    s.startsWith('kan') ||
    s.startsWith('ankan') ||
    s.startsWith('kakan') ||
    s.startsWith('daiminkan')
  );
}

function isRiichiAction(act: string): boolean {
  const s = String(act || '').toLowerCase();
  return s === 'riichi' || s.startsWith('riichi:');
}

const TILE_STR_TO_IDX: Record<string, number> = {
  '1m': 0, '2m': 1, '3m': 2, '4m': 3, '5m': 4, '5mr': 4, '0m': 4, '6m': 5, '7m': 6, '8m': 7, '9m': 8,
  '1p': 9, '2p': 10, '3p': 11, '4p': 12, '5p': 13, '5pr': 13, '0p': 13, '6p': 14, '7p': 15, '8p': 16, '9p': 17,
  '1s': 18, '2s': 19, '3s': 20, '4s': 21, '5s': 22, '5sr': 22, '0s': 22, '6s': 23, '7s': 24, '8s': 25, '9s': 26,
  E: 27, S: 28, W: 29, N: 30, P: 31, F: 32, C: 33,
};
const YAOCHU_IDXS = [0, 8, 9, 17, 18, 26, 27, 28, 29, 30, 31, 32, 33] as const;

function tileStrToIdx(t: string): number {
  return TILE_STR_TO_IDX[t] ?? -1;
}

function canSplitMentsu(c: Uint8Array, idx: number, rem: number): boolean {
  while (idx < 34 && c[idx] === 0) idx++;
  if (rem === 0) return idx >= 34;
  if (idx >= 34) return false;
  if (c[idx] >= 3) {
    c[idx] -= 3;
    if (canSplitMentsu(c, idx, rem - 1)) {
      c[idx] += 3;
      return true;
    }
    c[idx] += 3;
  }
  if (idx < 27 && idx % 9 <= 6 && c[idx + 1] > 0 && c[idx + 2] > 0) {
    c[idx]--;
    c[idx + 1]--;
    c[idx + 2]--;
    if (canSplitMentsu(c, idx, rem - 1)) {
      c[idx]++;
      c[idx + 1]++;
      c[idx + 2]++;
      return true;
    }
    c[idx]++;
    c[idx + 1]++;
    c[idx + 2]++;
  }
  return false;
}

function isCompleteStandard(c: Uint8Array, needMentsu: number): boolean {
  for (let p = 0; p < 34; p++) {
    if (c[p] >= 2) {
      c[p] -= 2;
      const ok = canSplitMentsu(c, 0, needMentsu);
      c[p] += 2;
      if (ok) return true;
    }
  }
  return false;
}

function isTenpai13(counts: Uint8Array, melds: number): boolean {
  const needMentsu = 4 - melds;
  if (needMentsu < 0) return false;
  if (melds === 0) {
    let pairs = 0;
    let singles = 0;
    for (let i = 0; i < 34; i++) {
      if (counts[i] === 2) pairs++;
      else if (counts[i] === 1) singles++;
    }
    if (pairs === 6 && singles === 1) return true;
    let totalYaochu = 0;
    let uniqYaochu = 0;
    for (const y of YAOCHU_IDXS) {
      if (counts[y] > 0) {
        totalYaochu += counts[y];
        uniqYaochu++;
      }
    }
    if (totalYaochu === 13 && uniqYaochu >= 12) return true;
  }
  for (let w = 0; w < 34; w++) {
    if (counts[w] >= 4) continue;
    const relevant =
      counts[w] > 0 ||
      (w < 27 && ((w % 9 > 0 && counts[w - 1] > 0) || (w % 9 < 8 && counts[w + 1] > 0)));
    if (!relevant) continue;
    counts[w]++;
    const ok = isCompleteStandard(counts, needMentsu);
    counts[w]--;
    if (ok) return true;
  }
  return false;
}

function canDiscardToTenpai14(counts: Uint8Array, totalMelds: number): boolean {
  for (let i = 0; i < 34; i++) {
    if (counts[i] <= 0) continue;
    counts[i]--;
    const ok = isTenpai13(counts, totalMelds);
    counts[i]++;
    if (ok) return true;
  }
  return false;
}

function tilesToCounts(tiles: string[]): Uint8Array {
  const c = new Uint8Array(34);
  for (const t of tiles) {
    const idx = tileStrToIdx(t);
    if (idx >= 0) c[idx]++;
  }
  return c;
}

function canCallCandidateReachTenpai(
  concealedTiles: string[],
  totalMelds: number,
  dec: ReviewDecision,
): boolean {
  const expected13 = 13 - totalMelds * 3;
  if (concealedTiles.length !== expected13 || totalMelds >= 4) return false;
  const baseCounts = tilesToCounts(concealedTiles);
  const triggerIdx = dec.trigger_pai ? tileStrToIdx(dec.trigger_pai) : -1;
  const actionsToCheck = new Set<string>();
  for (const c of dec.candidates || []) {
    if (c.action) actionsToCheck.add(String(c.action));
  }
  if (dec.actual) actionsToCheck.add(String(dec.actual));
  if (dec.best) actionsToCheck.add(String(dec.best));

  for (const act of actionsToCheck) {
    const low = act.toLowerCase();
    if (low.startsWith('pon')) {
      const m = act.slice(act.indexOf(':') + 1).match(/[1-9][mps]r?|0[mps]|[ESWNPFC]/g);
      const k = m && m.length > 0 ? tileStrToIdx(m[0]) : triggerIdx;
      if (k >= 0 && baseCounts[k] >= 2) {
        baseCounts[k] -= 2;
        const ok = canDiscardToTenpai14(baseCounts, totalMelds + 1);
        baseCounts[k] += 2;
        if (ok) return true;
      }
    } else if (low.startsWith('chi')) {
      const colonIdx = act.indexOf(':');
      const consumed = colonIdx >= 0 ? act.slice(colonIdx + 1).match(/[1-9][mps]r?|0[mps]|[ESWNPFC]/g) : null;
      if (consumed && consumed.length === 2) {
        const a = tileStrToIdx(consumed[0]);
        const b = tileStrToIdx(consumed[1]);
        if (a >= 0 && b >= 0) {
          const valid = a === b ? baseCounts[a] >= 2 : baseCounts[a] >= 1 && baseCounts[b] >= 1;
          if (valid) {
            baseCounts[a]--;
            baseCounts[b]--;
            const ok = canDiscardToTenpai14(baseCounts, totalMelds + 1);
            baseCounts[a]++;
            baseCounts[b]++;
            if (ok) return true;
          }
        }
      } else if (triggerIdx >= 0 && triggerIdx < 27) {
        const num = triggerIdx % 9;
        const pairs: Array<[number, number]> = [];
        if (num >= 2) pairs.push([triggerIdx - 2, triggerIdx - 1]);
        if (num >= 1 && num <= 7) pairs.push([triggerIdx - 1, triggerIdx + 1]);
        if (num <= 6) pairs.push([triggerIdx + 1, triggerIdx + 2]);
        for (const [a, b] of pairs) {
          if (baseCounts[a] >= 1 && baseCounts[b] >= 1) {
            baseCounts[a]--;
            baseCounts[b]--;
            const ok = canDiscardToTenpai14(baseCounts, totalMelds + 1);
            baseCounts[a]++;
            baseCounts[b]++;
            if (ok) return true;
          }
        }
      }
    }
  }
  return false;
}

interface SeatMeldSnapshot {
  openMelds: number;
  totalMelds: number;
  alreadyRiichi: boolean;
  hand: string[];
}

function removeOneTile(arr: string[], tile: string): void {
  const i = arr.indexOf(tile);
  if (i >= 0) {
    arr.splice(i, 1);
    return;
  }
  const targetIdx = tileStrToIdx(tile);
  if (targetIdx < 0) return;
  const j = arr.findIndex((t) => tileStrToIdx(t) === targetIdx);
  if (j >= 0) arr.splice(j, 1);
}

function extractSeatMeldsFromContext(
  meldsRaw: unknown[] | undefined,
  seat: number,
): { openMelds: number; totalMelds: number } | null {
  if (!Array.isArray(meldsRaw)) return null;
  const seatMelds: unknown[] =
    meldsRaw.length > 0 && Array.isArray(meldsRaw[0])
      ? Array.isArray(meldsRaw[seat])
        ? (meldsRaw[seat] as unknown[])
        : []
      : meldsRaw;
  let openMelds = 0;
  let totalMelds = 0;
  for (const m of seatMelds) {
    totalMelds++;
    const tp = typeof m === 'object' && m !== null ? String((m as { type?: unknown }).type || '').toLowerCase() : '';
    if (tp !== 'ankan') openMelds++;
  }
  return { openMelds, totalMelds };
}

function classifyDecisionScenes(
  dec: ReviewDecision,
  snap?: SeatMeldSnapshot | null,
): {
  hasRiichiOption: boolean;
  hasTenpaiBreakOption: boolean;
  isRiichiKeep: boolean;
  isTenpaiFuro: boolean;
  isCallScene: boolean;
} {
  const cands = dec.candidates || [];
  const riichiTiles = new Set<string>();
  let anyRiichiCand = false;
  let anyCallCand = false;
  for (const c of cands) {
    const a = String(c.action || '');
    if (isRiichiAction(a)) {
      anyRiichiCand = true;
      const m = /^riichi:(.+)$/i.exec(a);
      if (m) riichiTiles.add(m[1]);
    }
    if (isCallAction(a) && a !== 'skip' && a !== 'pass') {
      anyCallCand = true;
    }
  }
  const hasRiichiOption =
    dec.category === 'riichi' ||
    isRiichiAction(dec.actual) ||
    isRiichiAction(dec.best) ||
    anyRiichiCand;

  const ctxMelds = extractSeatMeldsFromContext(dec.context?.melds, Number(dec.seat ?? 0));
  const openMelds = snap ? snap.openMelds : (ctxMelds?.openMelds ?? 0);
  const totalMelds = snap ? snap.totalMelds : (ctxMelds?.totalMelds ?? 0);
  const isClosed = openMelds === 0;
  const alreadyRiichi = Boolean(snap?.alreadyRiichi);

  const isCallScene =
    dec.category === 'call' ||
    Boolean(dec.trigger_pai) ||
    isCallAction(dec.actual) ||
    isCallAction(dec.best) ||
    anyCallCand;

  let concealedTiles: string[] = [];
  if (snap && snap.hand.length > 0) {
    concealedTiles = snap.hand;
  } else if (Array.isArray(dec.context?.hand) && dec.context!.hand.length > 0) {
    concealedTiles = [...dec.context!.hand];
    if (dec.context!.drawn && concealedTiles.length % 3 === 1) {
      concealedTiles.push(dec.context!.drawn);
    }
  }

  const expected14 = 14 - totalMelds * 3;
  const tenpaiDiscardIdxs = new Set<number>();
  if (concealedTiles.length === expected14 && !isCallScene && dec.category !== 'agari' && dec.category !== 'kita') {
    const baseCounts = tilesToCounts(concealedTiles);
    for (let i = 0; i < 34; i++) {
      if (baseCounts[i] <= 0) continue;
      baseCounts[i]--;
      if (isTenpai13(baseCounts, totalMelds)) tenpaiDiscardIdxs.add(i);
      baseCounts[i]++;
    }
  }
  const hasHandTenpaiMap = tenpaiDiscardIdxs.size > 0;
  const canOwnTurnTenpai =
    !isCallScene &&
    dec.category !== 'agari' &&
    dec.category !== 'kita' &&
    (dec.shanten === 0 || hasHandTenpaiMap);

  const actIsRiichi = isRiichiAction(dec.actual);
  const bestIsRiichi = isRiichiAction(dec.best);
  const actionKeepsTenpai = (act: string): boolean => {
    const raw = String(act || '').trim();
    const low = raw.toLowerCase();
    if (!low) return false;
    if (low === 'riichi' || low === 'reach') return true;
    const t = raw.replace(/^(?:riichi|reach):/i, '');
    if (hasHandTenpaiMap) {
      const idx = tileStrToIdx(t);
      return idx >= 0 && tenpaiDiscardIdxs.has(idx);
    }
    if (riichiTiles.size > 0) {
      return riichiTiles.has(t);
    }
    return isRiichiAction(raw);
  };

  let tenpaiBreakProb = 0;
  if (hasHandTenpaiMap || riichiTiles.size > 0) {
    for (const c of cands) {
      const a = String(c.action || '').trim();
      const low = a.toLowerCase();
      if (!low || isCallAction(a) || low === 'tsumo' || low === 'ron' || low === 'hora') continue;
      if (!actionKeepsTenpai(a)) {
        tenpaiBreakProb += Math.max(0, Number(c.prob || 0));
      }
    }
  }

  const actKeepsTenpai = actionKeepsTenpai(dec.actual);
  const bestKeepsTenpai = actionKeepsTenpai(dec.best);
  const hasTenpaiBreakOption =
    isClosed &&
    !alreadyRiichi &&
    !isCallScene &&
    (canOwnTurnTenpai || hasRiichiOption) &&
    ((hasHandTenpaiMap || riichiTiles.size > 0) &&
      (!actKeepsTenpai || !bestKeepsTenpai || tenpaiBreakProb >= 0.15));

  // Riichi vs Dama decision (리치다마 판단):
  // Closed hand where actual & best are both tenpai-keeping choices and at least one is Riichi
  // (e.g. model recommends Riichi while user chose Dama, or user declared Riichi while model chose Dama).
  // Even if another model prefers breaking tenpai, this model's Riichi/Dama split marks hasRiichiOption=true,
  // while hasTenpaiBreakOption tracks whether any tenpai-breaking choice exists so pure Riichi/Dama can be filtered!
  const isRiichiDama =
    hasRiichiOption &&
    isClosed &&
    !alreadyRiichi &&
    !isCallScene &&
    (actIsRiichi || bestIsRiichi) &&
    actKeepsTenpai &&
    bestKeepsTenpai;

  // Closed tenpai judgment (텐파이 판단 - 멘젠):
  // Closed hand on own turn (not already in riichi) where tenpai is reachable/kept,
  // excluding pure tenpai-locked Riichi-vs-Dama spots (where no tenpai-breaking choice exists).
  const isPureRiichiDama = isRiichiDama && !hasTenpaiBreakOption;
  const isRiichiKeep =
    isClosed &&
    !alreadyRiichi &&
    !isCallScene &&
    !isPureRiichiDama &&
    (canOwnTurnTenpai || hasRiichiOption);

  const isTenpaiFuro =
    (!isClosed && canOwnTurnTenpai) ||
    (isCallScene && canCallCandidateReachTenpai(concealedTiles, totalMelds, dec));

  return {
    hasRiichiOption: isRiichiDama,
    hasTenpaiBreakOption,
    isRiichiKeep,
    isTenpaiFuro,
    isCallScene,
  };
}

function decisionNormLoss(dec: ReviewDecision, mode: GameMode, isProb: boolean): number {
  if (typeof dec.norm_loss === 'number' && Number.isFinite(dec.norm_loss)) {
    return dec.norm_loss;
  }
  const ev = Math.max(0, Number(dec.ev_loss || 0));
  if (isProb) return ev * 0.00063;
  return ev / (mode === '3p' ? 2.0 : 5 / 3);
}

export function extractQuizMomentsFromRecords(records: StoredReviewRecord[]): BlunderEntry[] {
  // Group identical moments across models so multi-model reviews deduplicate cleanly
  // and record consensus models.
  const grouped = new Map<string, BlunderEntry>();

  for (const rec of records) {
    const rev = rec.payload;
    if (!rev || !Array.isArray(rev.rounds)) continue;
    const isProb =
      rev.metric_type === 'prob' || rev.engine === 'miai' || rev.engine === 'pxr' || rev.engine === 'custom';

    const lastRoundNo =
      rev.round_type === 2
        ? rev.mode === '3p'
          ? 2
          : 3
        : rev.mode === '3p'
          ? 6
          : 7;

    for (let rIdx = 0; rIdx < rev.rounds.length; rIdx++) {
      const rnd = rev.rounds[rIdx];
      const decs = rnd.decisions || [];
      const roundIsAllLast = rnd.round_no >= lastRoundNo;

      // Precompute first riichi step and per-decision seat hand/meld snapshots in one O(N) pass
      const riichiFirstStep = new Map<number, number>();
      const decSnapByKey = new Map<string, SeatMeldSnapshot>();
      const pnum = rev.mode === '3p' ? 3 : 4;
      if (Array.isArray(rnd.events) && rnd.events.length > 0) {
        const neededByStep = new Map<number, number[]>();
        for (const d of decs) {
          const s = Number(d.seat ?? 0);
          const arr = neededByStep.get(d.step_idx);
          if (arr) arr.push(s);
          else neededByStep.set(d.step_idx, [s]);
        }
        const hands: string[][] = Array.from({ length: pnum }, () => []);
        const openMelds = new Array<number>(pnum).fill(0);
        const totalMelds = new Array<number>(pnum).fill(0);
        const inRiichi = new Array<boolean>(pnum).fill(false);

        for (let ei = 0; ei < rnd.events.length; ei++) {
          const ev = rnd.events[ei] as {
            type?: string;
            actor?: number;
            pai?: string;
            consumed?: string[];
            tehais?: string[][];
          };
          const needSeats = neededByStep.get(ei);
          if (needSeats) {
            for (const s of needSeats) {
              if (s >= 0 && s < pnum) {
                decSnapByKey.set(`${ei}:${s}`, {
                  openMelds: openMelds[s],
                  totalMelds: totalMelds[s],
                  alreadyRiichi: inRiichi[s],
                  hand: [...hands[s]],
                });
              }
            }
          }
          const et = ev.type;
          const actor = typeof ev.actor === 'number' ? ev.actor : -1;
          if (et === 'start_kyoku' && Array.isArray(ev.tehais)) {
            for (let s = 0; s < pnum; s++) {
              hands[s] = Array.isArray(ev.tehais[s]) ? ev.tehais[s].map(String) : [];
              openMelds[s] = 0;
              totalMelds[s] = 0;
              inRiichi[s] = false;
            }
          } else if (actor >= 0 && actor < pnum) {
            if (et === 'tsumo' && ev.pai) {
              hands[actor].push(String(ev.pai));
            } else if (et === 'dahai' && ev.pai) {
              removeOneTile(hands[actor], String(ev.pai));
            } else if (et === 'chi' || et === 'pon' || et === 'daiminkan') {
              if (Array.isArray(ev.consumed)) {
                for (const t of ev.consumed) removeOneTile(hands[actor], String(t));
              }
              openMelds[actor]++;
              totalMelds[actor]++;
            } else if (et === 'ankan') {
              if (Array.isArray(ev.consumed)) {
                for (const t of ev.consumed) removeOneTile(hands[actor], String(t));
              }
              totalMelds[actor]++;
            } else if (et === 'kakan' && ev.pai) {
              removeOneTile(hands[actor], String(ev.pai));
            } else if (et === 'nukidora' || et === 'kita') {
              if (ev.pai) removeOneTile(hands[actor], String(ev.pai));
              else removeOneTile(hands[actor], 'N');
            } else if (et === 'reach_accepted' || et === 'reach') {
              if (!riichiFirstStep.has(actor)) riichiFirstStep.set(actor, ei);
              if (et === 'reach_accepted') inRiichi[actor] = true;
            }
          }
        }
      }

      for (const dec of decs) {
        const sev: SeverityLevel = effectiveDecisionSeverity(
          dec,
          rev.mode,
          isProb ? 'prob' : 'ev',
          rev.engine,
          rev.model_version,
        );
        if (!isBlunderSeverity(sev) && (dec.candidates?.length ?? 0) < 2) continue;
        const seat = Number(dec.seat ?? 0);
        const seatName = rev.seats?.[seat]?.nickname || `Player ${seat + 1}`;
        const key = `${rev.paipu_id}:${rIdx}:${dec.step_idx}:${seat}`;
        const normLoss = decisionNormLoss(dec, rev.mode, isProb);

        let facingRiichi = Boolean(dec.facing_riichi);
        if (!facingRiichi && Array.isArray(dec.context?.riichi_seats)) {
          facingRiichi = dec.context!.riichi_seats.some((s) => Number(s) !== seat);
        }
        if (!facingRiichi && riichiFirstStep.size > 0) {
          for (const [rSeat, rStep] of riichiFirstStep.entries()) {
            if (rSeat !== seat && rStep < dec.step_idx) {
              facingRiichi = true;
              break;
            }
          }
        }
        const isOya = Boolean(dec.is_oya) || seat === rnd.oya;
        const isAllLast = Boolean(dec.is_all_last) || roundIsAllLast;
        const seatSnap = decSnapByKey.get(`${dec.step_idx}:${seat}`) ?? null;
        const scenes = classifyDecisionScenes({ ...dec, facing_riichi: facingRiichi }, seatSnap);

        const existing = grouped.get(key);
        if (existing) {
          if (isBlunderSeverity(sev) && !existing.consensusModels.includes(rev.model_version)) {
            existing.consensusModels.push(rev.model_version);
          }
          existing.hasRiichiOption = existing.hasRiichiOption || scenes.hasRiichiOption;
          existing.hasTenpaiBreakOption = existing.hasTenpaiBreakOption || scenes.hasTenpaiBreakOption;
          existing.isRiichiKeep = existing.isRiichiKeep || scenes.isRiichiKeep;
          existing.isTenpaiFuro = existing.isTenpaiFuro || scenes.isTenpaiFuro;
          if (existing.isTenpaiFuro) {
            existing.hasRiichiOption = false;
            existing.hasTenpaiBreakOption = false;
            existing.isRiichiKeep = false;
          } else if (existing.hasTenpaiBreakOption) {
            // Any model considering tenpai-break qualifies for 텐파이 판단(멘젠) as well,
            // while keeping hasRiichiOption=true if at least one model split Riichi vs Dama!
            existing.isRiichiKeep = true;
          }
          existing.isCallScene = existing.isCallScene || scenes.isCallScene;
          existing.facingRiichi = existing.facingRiichi || facingRiichi;
          existing.isOya = existing.isOya || isOya;
          existing.isAllLast = existing.isAllLast || isAllLast;
          existing.ledToDealIn = existing.ledToDealIn || Boolean(dec.led_to_deal_in);
          // Prefer higher severity or higher normalized loss as representative entry
          if (
            SEV_RANK[sev] > SEV_RANK[existing.severity] ||
            (SEV_RANK[sev] === SEV_RANK[existing.severity] && normLoss > existing.normLoss)
          ) {
            existing.reviewId = rec.id;
            existing.engine = rev.engine;
            existing.modelVersion = rev.model_version;
            existing.severity = sev;
            existing.evLoss = dec.ev_loss;
            existing.normLoss = normLoss;
            existing.prob = dec.prob;
            existing.bestProb = dec.best_prob ?? dec.candidates?.[0]?.prob ?? 0;
            existing.best = dec.best;
          }
          continue;
        }

        const rawHand = Array.isArray(dec.context?.hand) ? dec.context!.hand : [];
        const drawn = dec.context?.drawn ?? null;
        const mainHand = [...rawHand];
        if (drawn) {
          const di = mainHand.lastIndexOf(drawn);
          if (di >= 0 && mainHand.length % 3 === 2) {
            mainHand.splice(di, 1);
          }
        }

        grouped.set(key, {
          key,
          reviewId: rec.id,
          paipuId: rev.paipu_id,
          sourceName: rec.source_name || rev.source_name || rev.paipu_id,
          platform: detectPlatform(rec),
          mode: rev.mode,
          engine: rev.engine,
          modelVersion: rev.model_version,
          roundIdx: rIdx,
          roundNo: rnd.round_no,
          honba: rnd.honba,
          seat,
          seatName,
          stepIdx: dec.step_idx,
          turn: dec.turn,
          category: dec.category,
          actual: dec.actual,
          best: dec.best,
          severity: sev,
          evLoss: dec.ev_loss,
          normLoss,
          prob: dec.prob,
          bestProb: dec.best_prob ?? dec.candidates?.[0]?.prob ?? 0,
          ledToDealIn: Boolean(dec.led_to_deal_in),
          facingRiichi,
          isOya,
          isAllLast,
          hasRiichiOption: scenes.hasRiichiOption,
          hasTenpaiBreakOption: scenes.hasTenpaiBreakOption,
          isRiichiKeep: scenes.isRiichiKeep,
          isTenpaiFuro: scenes.isTenpaiFuro,
          isCallScene: scenes.isCallScene,
          hand: sortMjaiTiles(mainHand),
          drawn,
          dora: Array.isArray(dec.context?.dora) ? dec.context!.dora : [],
          consensusModels: isBlunderSeverity(sev) ? [rev.model_version] : [],
          createdAt: rec.created_at,
        });
      }
    }
  }

  return Array.from(grouped.values());
}

export function extractBlundersFromRecords(records: StoredReviewRecord[]): BlunderEntry[] {
  return extractQuizMomentsFromRecords(records).filter((b) => isBlunderSeverity(b.severity));
}

export function filterQuizMoments(items: BlunderEntry[], filter: QuizDeckFilter): BlunderEntry[] {
  const out = items.filter((b) => {
    if (filter.mode !== 'all' && b.mode !== filter.mode) return false;
    if (filter.source === 'bookmarks') {
      if (!filter.bookmarkKeys || !filter.bookmarkKeys.has(b.key)) return false;
    } else if (filter.source === 'mine' && filter.nicknames.length > 0) {
      if (!matchesUserNickname(b.seatName, filter.nicknames, b.platform)) return false;
    }

    if (filter.source !== 'bookmarks') {
      if (filter.severity === 'minor' && b.severity === 'match') return false;
      if (filter.severity === 'bad' && !isBlunderSeverity(b.severity)) return false;
      if (filter.severity === 'major' && b.severity !== 'major' && b.severity !== 'critical') return false;
      if (filter.severity === 'consensus' && (!isBlunderSeverity(b.severity) || b.consensusModels.length < 2)) {
        return false;
      }
    }

    if (filter.category !== 'all') {
      if (filter.category === 'call' && !b.isCallScene) return false;
      else if (filter.category === 'riichi') {
        if (!b.hasRiichiOption) return false;
        if (!filter.includeTenpaiBreak && b.hasTenpaiBreakOption) return false;
      }
      else if (filter.category === 'riichi_keep' && !b.isRiichiKeep) return false;
      else if (filter.category === 'tenpai_furo' && !b.isTenpaiFuro) return false;
      else if (filter.category === 'discard' && (b.category !== 'discard' || b.isCallScene)) return false;
      else if (filter.category === 'agari' && b.category !== 'agari') return false;
      else if (filter.category === 'kita' && b.category !== 'kita') return false;
    }

    if (filter.situation !== 'all') {
      if (filter.situation === 'facing_riichi' && !b.facingRiichi) return false;
      if (filter.situation === 'deal_in' && !b.ledToDealIn) return false;
      if (filter.situation === 'defense' && !b.facingRiichi && !b.ledToDealIn) return false;
      if (filter.situation === 'all_last' && !b.isAllLast) return false;
    }

    if (filter.turnStage !== 'all') {
      if (filter.turnStage === 'early' && b.turn > 6) return false;
      if (filter.turnStage === 'mid' && (b.turn < 7 || b.turn > 11)) return false;
      if (filter.turnStage === 'late' && b.turn < 12) return false;
    }

    if (filter.modelVersion !== 'all') {
      if (b.modelVersion !== filter.modelVersion && !b.consensusModels.includes(filter.modelVersion)) {
        return false;
      }
    }
    if (filter.paipuIds && filter.paipuIds.size > 0) {
      if (!filter.paipuIds.has(b.paipuId)) return false;
    } else if (filter.paipuId !== 'all' && b.paipuId !== filter.paipuId) {
      return false;
    }
    return true;
  });

  if (filter.sort === 'loss') {
    out.sort((a, b) => SEV_RANK[b.severity] - SEV_RANK[a.severity] || b.normLoss - a.normLoss);
  } else if (filter.sort === 'recent') {
    out.sort((a, b) => b.createdAt - a.createdAt || a.roundIdx - b.roundIdx || a.stepIdx - b.stepIdx);
  } else {
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
  }
  return out;
}

export function filterBlunders(items: BlunderEntry[], filter: BlunderFilter): BlunderEntry[] {
  const out = items.filter((b) => {
    if (filter.mode !== 'all' && b.mode !== filter.mode) return false;
    if (filter.onlyMyNicknames && filter.nicknames.length > 0) {
      if (!matchesUserNickname(b.seatName, filter.nicknames, b.platform)) return false;
    }
    if (filter.severity === 'major' && b.severity !== 'major' && b.severity !== 'critical') {
      return false;
    }
    if (filter.severity === 'consensus' && b.consensusModels.length < 2) {
      return false;
    }
    return true;
  });

  if (filter.sort === 'loss') {
    out.sort((a, b) => SEV_RANK[b.severity] - SEV_RANK[a.severity] || b.normLoss - a.normLoss);
  } else {
    out.sort((a, b) => b.createdAt - a.createdAt || a.roundIdx - b.roundIdx || a.stepIdx - b.stepIdx);
  }
  return out;
}

export function collectKnownSeatNames(records: StoredReviewRecord[]): string[] {
  const counts = new Map<string, { display: string; count: number }>();
  for (const rec of records) {
    for (const s of rec.payload.seats || []) {
      const name = String(s.nickname || '').trim();
      if (!name || /^Player \d+$/i.test(name)) continue;
      const low = name.toLowerCase();
      const prev = counts.get(low);
      if (prev) prev.count += 1;
      else counts.set(low, { display: name, count: 1 });
    }
  }
  return Array.from(counts.values())
    .sort((a, b) => b.count - a.count || a.display.localeCompare(b.display))
    .map((x) => x.display);
}
