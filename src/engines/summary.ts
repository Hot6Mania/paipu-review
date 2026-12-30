/**
 * Exact holo-tracker severity, AI rating, and absolute S+~D grade computation
 * ported from holo_tracker/review_store.py so local reviews match holo-tracker metrics 1:1.
 */

import type {
  GameMode,
  MetricType,
  ReviewDecision,
  ReviewResultV1,
  SeatSummaryStats,
  SeverityLevel,
} from './types.ts';

const MATCH_LOSS_EPS = 1e-6;
const UTILITY_SPAN: Record<GameMode, number> = { '4p': 5.0 / 3.0, '3p': 2.0 };
const HOLO2_NORM_SCALE = 0.00063;
/** Aligns Miai's official 1.0 pt big-blunder scale with Prism's MAJOR_BLUNDER_NORM (0.0036). */
export const MIAI_PT_NORM_SCALE = 0.0036;
const RATING_ALPHA = 350.0;

const PROB_CLOSE_MIN = 0.1;
/** Official Miai blunder cutoff (`riichi.miai.moe`: BAD_MOVE = 0.01 = 1%) */
const MIAI_PROB_CLOSE_MIN = 0.01;
/** Official Miai big-blunder pt cutoff (`MIAI_BIG_BLUNDER_PT = 1.0`) */
const MIAI_MAJOR_PT = 1.0;
const MIAI_CRITICAL_PT = 2.0;
const PROB_BAD_MIN = 0.001;
const PROB_CRITICAL_MAX = 0.0001;
/** PxR policy softmax (T=1.0) blunder cutoffs */
const PXR_PROB_CLOSE_MIN = 0.1;
const PXR_PROB_MAJOR_MAX = 0.02;
const PXR_PROB_CRITICAL_MAX = 0.005;
const TIE_EV_NORM_GUARD = 0.0003;

export function isPxrModel(engine?: string, modelVersion?: string): boolean {
  if (String(engine || '').toLowerCase() === 'pxr') return true;
  return String(modelVersion || '').toLowerCase().startsWith('pxr');
}

export function isMiaiModel(engine?: string, modelVersion?: string): boolean {
  if (String(engine || '').toLowerCase() === 'miai') return true;
  return String(modelVersion || '').toLowerCase().startsWith('miai');
}

/**
 * Returns true when a decision occurred at or after a round's `review_start_step`
 * (the Play-On branch point after a synthesized/edited prefix), excluding synthetic
 * pre-edit turns from blunder & rating statistics.
 */
export function isDecisionAtOrAfterReviewStart(
  dec: Pick<ReviewDecision, 'step_idx' | 'trigger_event_idx'>,
  reviewStartStep?: number,
): boolean {
  if (!reviewStartStep || reviewStartStep <= 0) return true;
  if (typeof dec.trigger_event_idx === 'number') {
    return dec.trigger_event_idx >= reviewStartStep - 1;
  }
  return dec.step_idx >= reviewStartStep;
}

function isLegacyAlpha2Model(modelVersion?: string): boolean {
  const low = String(modelVersion || '').toLowerCase();
  return low.startsWith('holo-2') || low.startsWith('alpha-2');
}

const BAD_MOVE_NORM = 0.0012;
const MAJOR_BLUNDER_NORM = 0.0036;
const CRITICAL_BLUNDER_NORM = 0.009;

const GRADE_LABELS = ['S+', 'S', 'S-', 'A', 'B', 'C', 'D'] as const;
const MIN_GRADE_DECISIONS = 10;
const GRADE_REF_LOSS_PER_BAD: Record<MetricType, number> = { ev: 0.0065, prob: 0.0038 };
const GRADE_PEAK_SCALE: Record<MetricType, number> = { ev: 0.25, prob: 0.55 };

export function gradeCutoffsFor(
  mode: GameMode,
  metricType: MetricType,
  opts?: { engine?: string; modelVersion?: string },
): readonly number[] {
  if (metricType === 'prob') {
    // PxR uses T=1.0 policy softmax (naturally +7~9 pts higher rating than sharp Q-value models),
    // so cutoffs are strictly calibrated (+7~24 pts above legacy) to match strict Miai/Prism S+~D tiers.
    if (isPxrModel(opts?.engine, opts?.modelVersion)) {
      return [92.0, 86.5, 81.5, 73.0, 62.0, 48.0];
    }
    // Legacy holo-2/alpha-2 imports used 10% blunder cutoff (much higher bad_move_rate -> lower index)
    if (isLegacyAlpha2Model(opts?.modelVersion)) {
      return [54.5, 44.5, 34.5, 20.5, 2.5, -21.5];
    }
    // Official Miai (1% blunder cutoff + pt_loss major/critical severity):
    // Calibrated against real Miai B/C/H decision distributions (avg_norm_loss ~0.00012,
    // minor prob/best_prob ~0.40, composite rating + blunder/major/peak penalties):
    //   S+ (~<=3% bad, 0 major), S (~<=5.5-6%), S- (~<=8.5-8.8%), A (~9-12.5%), B (~13-17%), C (~18-22%), D (>22%).
    return mode === '3p'
      ? [86.0, 80.0, 75.5, 67.0, 56.0, 43.0]
      : [88.0, 82.0, 77.5, 69.0, 58.0, 45.0];
  }
  // Epsilon-Prism (EV utility loss):
  // Empirically calibrated against paired server reviews (Prism vs Miai vs PxR) so Prism
  // aligns with Miai/PxR grade distributions instead of inflating ~+1.4 tiers in 4P / +0.6 in 3P.
  return mode === '3p'
    ? [89.0, 82.5, 76.5, 67.0, 54.0, 38.0]
    : [93.5, 88.5, 84.0, 75.0, 62.0, 45.0];
}

export function classifySeverity(
  evLoss: number,
  mode: GameMode,
  opts: {
    actualRank?: number;
    prob?: number | null;
    ptLoss?: number | null;
    ledToDealIn?: boolean;
    metricType?: MetricType;
    engine?: string;
    modelVersion?: string;
  } = {},
): SeverityLevel {
  const loss = Math.max(0, Number(evLoss) || 0);
  if ((opts.actualRank !== undefined && opts.actualRank === 1) || loss <= MATCH_LOSS_EPS) {
    return 'match';
  }
  const span = UTILITY_SPAN[mode] ?? UTILITY_SPAN['4p'];
  const hasPtLoss = opts.ptLoss !== undefined && opts.ptLoss !== null && Number.isFinite(opts.ptLoss);
  const norm =
    opts.metricType === 'prob'
      ? hasPtLoss
        ? Math.max(0, Number(opts.ptLoss)) * MIAI_PT_NORM_SCALE
        : loss * HOLO2_NORM_SCALE
      : loss / span;
  const pxr = isPxrModel(opts.engine, opts.modelVersion);
  if (opts.prob !== undefined && opts.prob !== null && Number.isFinite(opts.prob)) {
    const p = Math.max(0, Math.min(1, Number(opts.prob)));
    if (pxr) {
      if (p >= PXR_PROB_CLOSE_MIN) return 'minor';
      if (p < PXR_PROB_CRITICAL_MAX || (p < PXR_PROB_MAJOR_MAX && opts.ledToDealIn)) {
        return 'critical';
      }
      if (p < PXR_PROB_MAJOR_MAX) return 'major';
      return 'bad';
    }
    const closeMin = opts.metricType === 'prob' ? MIAI_PROB_CLOSE_MIN : PROB_CLOSE_MIN;
    if (p >= closeMin || (opts.metricType !== 'prob' && loss > 0 && norm < TIE_EV_NORM_GUARD)) {
      return 'minor';
    }
    // For Miai decisions with pt_loss, classify major/critical by real E[V] pt loss
    // (official Miai big blunder >= 1.0pt) instead of raw ultra-sharp softmax tail probabilities.
    if (opts.metricType === 'prob' && hasPtLoss) {
      const pt = Math.max(0, Number(opts.ptLoss));
      if (pt >= MIAI_CRITICAL_PT || (pt >= MIAI_MAJOR_PT && opts.ledToDealIn)) return 'critical';
      if (pt >= MIAI_MAJOR_PT) return 'major';
      return 'bad';
    }
    if (p >= PROB_BAD_MIN) return 'bad';
    if (p <= PROB_CRITICAL_MAX || opts.ledToDealIn) return 'critical';
    return 'major';
  }
  if (norm >= CRITICAL_BLUNDER_NORM) return 'critical';
  if (norm >= MAJOR_BLUNDER_NORM) return 'major';
  if (norm >= BAD_MOVE_NORM) return 'bad';
  return 'minor';
}

export function effectiveDecisionSeverity(
  dec: ReviewDecision,
  mode: GameMode,
  metricType: MetricType,
  engine?: string,
  modelVersion?: string,
): SeverityLevel {
  if (
    isPxrModel(engine, modelVersion) ||
    (isMiaiModel(engine, modelVersion) &&
      typeof dec.pt_loss === 'number' &&
      Number.isFinite(dec.pt_loss))
  ) {
    const isForcedSingleChoice = Array.isArray(dec.candidates) && dec.candidates.length === 1;
    if (isForcedSingleChoice) return 'match';
    return classifySeverity(dec.ev_loss, mode, {
      actualRank: dec.actual_rank,
      prob: dec.prob,
      ptLoss: dec.pt_loss,
      ledToDealIn: dec.led_to_deal_in,
      metricType,
      engine,
      modelVersion,
    });
  }
  return dec.severity ?? (dec.actual_rank === 1 ? 'match' : 'minor');
}

export function probToLosses(
  bestProb: number,
  candProb: number,
  isBest: boolean,
  logitGap?: number | null,
): { evLoss: number; normLoss: number } {
  if (isBest) return { evLoss: 0, normLoss: 0 };
  if (logitGap !== undefined && logitGap !== null && Number.isFinite(logitGap)) {
    const nll = Math.max(0, logitGap);
    return {
      evLoss: Number(nll.toFixed(5)),
      normLoss: Number((nll * HOLO2_NORM_SCALE).toFixed(6)),
    };
  }
  const bp = Math.max(bestProb, 1e-4);
  const cp = Math.max(candProb, 1e-4);
  const nll = Math.max(0, Math.log(bp / cp));
  return {
    evLoss: Number(nll.toFixed(5)),
    normLoss: Number((nll * HOLO2_NORM_SCALE).toFixed(6)),
  };
}

function decisionProbRatio(dec: ReviewDecision, isMatch: boolean): number {
  if (isMatch || dec.actual_rank === 1) return 1.0;
  const bestP = dec.best_prob ?? dec.candidates?.[0]?.prob ?? 0;
  if (bestP <= 1e-9) return dec.prob > 0 ? 1.0 : 0.0;
  return Math.max(0, Math.min(1, Math.max(0, dec.prob) / bestP));
}

export function computeGradeIndex(args: {
  rating: number;
  badRate: number;
  majorRate: number;
  criticalRate: number;
  matchRate: number;
  avgNormLoss: number;
  maxNormLoss: number;
  metricType: MetricType;
}): number {
  const mt = args.metricType;
  const refLpb = GRADE_REF_LOSS_PER_BAD[mt];
  let sevMult = 1.0;
  if (args.badRate > 0) {
    const lossPerBad = (args.avgNormLoss * 100.0) / Math.max(args.badRate, 1.0);
    sevMult = Math.max(0.6, Math.min(1.85, Math.sqrt(Math.max(0, lossPerBad) / refLpb)));
  }
  const avgNormMilli = args.avgNormLoss * 1000.0;
  const peakMilli = Math.max(0, args.maxNormLoss) * 1000.0;
  const peakPen = Math.min(14.0, GRADE_PEAK_SCALE[mt] * peakMilli);
  const cumLossPen = 2.0 * avgNormMilli;
  const badPen = 0.55 * args.badRate * sevMult;
  const majPen = 2.0 * args.majorRate * (0.6 + 0.4 * sevMult);
  const critPen = 2.4 * args.criticalRate;
  const matchBonus = 0.1 * (args.matchRate - 60.0);
  return Number(
    (args.rating - cumLossPen - badPen - majPen - critPen - peakPen + matchBonus).toFixed(4),
  );
}

export function gradeFromCutoffs(indexVal: number | null, cutoffs: readonly number[]): string | null {
  if (indexVal === null || cutoffs.length < 6) return null;
  for (let i = 0; i < 6; i++) {
    if (indexVal >= cutoffs[i]) return GRADE_LABELS[i];
  }
  return GRADE_LABELS[6];
}

export function summarizeReviewSeats(
  payload: ReviewResultV1,
  opts?: { forceReclassify?: boolean },
): Record<number, SeatSummaryStats> {
  const mode: GameMode = payload.mode === '3p' ? '3p' : '4p';
  const pnum = mode === '3p' ? 3 : 4;
  const span = UTILITY_SPAN[mode];
  const metricType: MetricType = payload.metric_type === 'prob' ? 'prob' : 'ev';
  const cutoffs = gradeCutoffsFor(mode, metricType, {
    engine: payload.engine,
    modelVersion: payload.model_version,
  });

  interface Acc {
    decisions: number;
    exact: number;
    top2: number;
    top3: number;
    bad: number;
    major: number;
    critical: number;
    evLossSum: number;
    normLossSum: number;
    ratingScoreSum: number;
    maxEvLoss: number;
    maxNormLoss: number;
  }

  const accs: Acc[] = Array.from({ length: pnum }, () => ({
    decisions: 0,
    exact: 0,
    top2: 0,
    top3: 0,
    bad: 0,
    major: 0,
    critical: 0,
    evLossSum: 0,
    normLossSum: 0,
    ratingScoreSum: 0,
    maxEvLoss: 0,
    maxNormLoss: 0,
  }));

  for (const rnd of payload.rounds || []) {
    for (const dec of rnd.decisions || []) {
      const seat = Number(dec.seat ?? 0);
      if (seat < 0 || seat >= pnum) continue;
      const acc = accs[seat];
      const evLoss = Math.max(0, Number(dec.ev_loss ?? 0));
      const isForcedSingleChoice = Array.isArray(dec.candidates) && dec.candidates.length === 1;
      const sev =
        !opts?.forceReclassify && dec.severity
          ? dec.severity
          : isForcedSingleChoice
            ? 'match'
            : classifySeverity(evLoss, mode, {
                actualRank: dec.actual_rank,
                prob: dec.prob,
                ptLoss: dec.pt_loss,
                ledToDealIn: dec.led_to_deal_in,
                metricType,
                engine: payload.engine,
                modelVersion: payload.model_version,
              });
      dec.severity = sev;
      const useMiaiPtNorm =
        metricType === 'prob' &&
        isMiaiModel(payload.engine, payload.model_version) &&
        typeof dec.pt_loss === 'number' &&
        Number.isFinite(dec.pt_loss);
      const normLoss =
        !opts?.forceReclassify && dec.norm_loss !== undefined
          ? Math.max(0, Number(dec.norm_loss))
          : useMiaiPtNorm
            ? Number((Math.max(0, dec.pt_loss!) * MIAI_PT_NORM_SCALE).toFixed(6))
            : metricType === 'prob'
              ? evLoss * HOLO2_NORM_SCALE
              : evLoss / span;
      dec.norm_loss = normLoss;

      // Official Miai skips forced single-choice decisions (candidates.length === 1) from summary stats
      if (metricType === 'prob' && isForcedSingleChoice) continue;

      const isMatch = sev === 'match' || dec.actual_rank === 1 || evLoss <= MATCH_LOSS_EPS;
      const isBad = sev === 'bad' || sev === 'major' || sev === 'critical';
      const isMajor = sev === 'major' || sev === 'critical';
      const isCritical = sev === 'critical';

      acc.decisions += 1;
      if (isMatch) acc.exact += 1;
      if (dec.actual_rank <= 2 || isMatch) acc.top2 += 1;
      if (dec.actual_rank <= 3 || isMatch) acc.top3 += 1;
      if (isBad) acc.bad += 1;
      if (isMajor) acc.major += 1;
      if (isCritical) acc.critical += 1;
      acc.evLossSum += evLoss;
      acc.normLossSum += normLoss;
      if (evLoss > acc.maxEvLoss) acc.maxEvLoss = evLoss;
      if (normLoss > acc.maxNormLoss) acc.maxNormLoss = normLoss;
      if (metricType === 'prob') {
        acc.ratingScoreSum += decisionProbRatio(dec, isMatch);
      }
    }
  }

  const out: Record<number, SeatSummaryStats> = {};
  for (let s = 0; s < pnum; s++) {
    const a = accs[s];
    const n = a.decisions;
    const pct = (v: number) => (n > 0 ? Number(((v * 100) / n).toFixed(2)) : null);
    const matchRate = pct(a.exact);
    const badRate = pct(a.bad);
    const majorRate = pct(a.major);
    const criticalRate = pct(a.critical);
    const avgEvLoss = n > 0 ? Number((a.evLossSum / n).toFixed(5)) : null;
    const avgNormLoss = n > 0 ? Number((a.normLossSum / n).toFixed(6)) : null;

    let rating: number | null = null;
    if (n > 0) {
      if (metricType === 'prob') {
        rating = Number(Math.max(0, Math.min(100, (100 * a.ratingScoreSum) / n)).toFixed(2));
      } else {
        const avgNorm = a.normLossSum / n;
        rating = Number(Math.max(0, Math.min(100, 100 * Math.exp(-RATING_ALPHA * avgNorm))).toFixed(2));
      }
    }

    let gradeIndex: number | null = null;
    let grade: string | null = null;
    if (n >= MIN_GRADE_DECISIONS && rating !== null && avgNormLoss !== null) {
      gradeIndex = computeGradeIndex({
        rating,
        badRate: badRate ?? 0,
        majorRate: majorRate ?? 0,
        criticalRate: criticalRate ?? 0,
        matchRate: matchRate ?? 0,
        avgNormLoss,
        maxNormLoss: a.maxNormLoss,
        metricType,
      });
      grade = gradeFromCutoffs(gradeIndex, cutoffs);
    }

    out[s] = {
      seat_id: s,
      nickname: payload.seats?.[s]?.nickname || `Player ${s + 1}`,
      decisions: n,
      exact_matches: a.exact,
      top2_matches: a.top2,
      top3_matches: a.top3,
      match_rate: matchRate,
      top2_rate: pct(a.top2),
      top3_rate: pct(a.top3),
      bad_moves: a.bad,
      major_blunders: a.major,
      critical_blunders: a.critical,
      bad_move_rate: badRate,
      major_blunder_rate: majorRate,
      critical_blunder_rate: criticalRate,
      avg_ev_loss: avgEvLoss,
      avg_norm_loss: avgNormLoss,
      max_ev_loss: Number(a.maxEvLoss.toFixed(5)),
      rating,
      grade,
      grade_index: gradeIndex,
    };
  }
  return out;
}

/**
 * Recalibrate any loaded review (Prism or Miai) in place so previously saved local
 * reviews always use current holo-tracker Prism thresholds and official Miai 1% blunder cutoffs.
 */
export function recalibrateReview(payload: ReviewResultV1): ReviewResultV1 {
  if (!payload || !Array.isArray(payload.rounds)) {
    return payload;
  }
  payload.seat_summaries = summarizeReviewSeats(payload, { forceReclassify: true });
  return payload;
}

export const recalibratePrismReview = recalibrateReview;
