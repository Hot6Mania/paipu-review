/**
 * Miai scoring, defense/attack histogram helpers, and Luck/Skill report calculation.
 * Mirrors Miai's official outcome tiers ([1000, 2000, 4000, 8000, 12000, 18000])
 * and E[V] pt loss / luck decomposition.
 */

import type { ReviewDecision, ReviewResultV1 } from './types.ts';

export const MIAI_TIERS = [1000, 2000, 4000, 8000, 12000, 18000] as const;
export const MIAI_HIST_UNIT = 10000;
export const MIAI_DEFENCE_FULL = 0.15;
export const MIAI_ATTACK_FULL = 0.30;

export const MIAI_DOUBTFUL_PT = 0.21;
export const MIAI_BIG_BLUNDER_PT = 1.0;
export const MIAI_BAD_MOVE_PROB = 0.01;

/** Official Miai closeness: actual move probability relative to Miai's top choice (1.0 for exact match). */
export function decisionCloseness(dec: ReviewDecision): number {
  if (dec.actual_rank === 1) return 1;
  const bestProb = Math.max(
    Number(dec.best_prob ?? 0),
    ...((dec.candidates || []).map((c) => Number(c.prob || 0))),
  );
  if (!(bestProb > 0)) return 0;
  const actProb = Math.max(0, Number(dec.prob || 0));
  return Math.max(0, Math.min(1, actProb / bestProb));
}

export interface MiaiScoringProfile {
  placePoints: number[];
  pointsPerPt: number;
  startPoints: number;
  ptPerUnit: number;
}

const BOT_WEIGHTS: Record<string, Record<string, number[]>> = {
  '3': { A: [12, 6, 1], B: [8, 8, 1], C: [6, 12, 1] },
  '4': { A: [9, 3, 3, 1], B: [6, 6, 6, 1], C: [3, 3, 9, 1], H: [3, 3, 9, 1] },
};

const PLACE_POINTS: Record<string, Record<string, number[]>> = {
  '3': {
    A: [50, -10, -40],
    B: [40, 0, -40],
    C: [40, 10, -50],
  },
  '4': {
    A: [48.75, 3.75, -11.25, -41.25],
    B: [45, 15, -15, -45],
    C: [41.25, 11.25, -3.75, -48.75],
    H: [41.25, 11.25, -3.75, -48.75],
  },
};

export function extractMiaiBotFromVersion(modelVersion: string): string {
  const mv = String(modelVersion || '').toLowerCase();
  const m = /-(a|b|c|h)(?:$|[^a-z])/.exec(mv);
  return m ? m[1].toUpperCase() : 'B';
}

export function getMiaiScoringProfile(players: 3 | 4, bot: string): MiaiScoringProfile {
  const b = String(bot || 'B').toUpperCase();
  const key = String(players);
  const w = BOT_WEIGHTS[key]?.[b] ?? (players === 3 ? [8, 8, 1] : [6, 6, 6, 1]);
  const raw = w[players - 1];
  const unit = (players === 3 ? 17500 : 12500) / raw;
  const norm = players === 3 ? 2.0 : 1.5;
  const total = w.reduce((a, x) => a + x, 0);
  const pointsPerPt = players === 3 ? 10500 : 10000;
  const startPoints = players === 3 ? 35000 : 25000;
  const ptPerUnit = (unit * total) / (norm * pointsPerPt);
  const placePoints = PLACE_POINTS[key]?.[b] ?? (players === 3 ? [40, 0, -40] : [45, 15, -15, -45]);
  return { placePoints, pointsPerPt, startPoints, ptPerUnit };
}

export function decisionPtLoss(dec: ReviewDecision, profile: MiaiScoringProfile): number | null {
  if (typeof dec.pt_loss === 'number' && Number.isFinite(dec.pt_loss)) {
    return Math.max(0, dec.pt_loss);
  }
  if (
    typeof dec.temperature === 'number' &&
    Number.isFinite(dec.temperature) &&
    typeof dec.logit_gap === 'number' &&
    Number.isFinite(dec.logit_gap)
  ) {
    return Math.max(0, dec.temperature * Math.max(0, dec.logit_gap) * profile.ptPerUnit);
  }
  if (dec.actual_rank === 1) return 0;
  return null;
}

export interface MiaiSeatReport {
  seat: number;
  nickname: string;
  place: number;
  finalScore: number;
  decisions: number;
  matches: number;
  doubtful: number;
  bad: number;
  bigBad: number;
  matchRate: number;
  badRate: number;
  bigBadRate: number;
  avgLossPt: number;
  totalSkillLossPt: number;
  badTotalLossPt: number;
  gameResultPt: number;
  skillPt: number;
  luckPt: number;
  stars: number;
  skillVerdict: 'good' | 'even' | 'bad';
  luckVerdict: 'good' | 'even' | 'bad';
  hands: number;
  wins: number;
  winPoints: number;
  dealIns: number;
  dealInPoints: number;
  riichi: number;
  callHands: number;
  profile: MiaiScoringProfile;
}

function finalScoresFromReview(rev: ReviewResultV1, players: 3 | 4, startPoints: number): number[] {
  const scores = new Array<number>(players).fill(startPoints);
  if (!rev.rounds?.length) return scores;
  const last = rev.rounds[rev.rounds.length - 1];
  for (let s = 0; s < players; s++) {
    scores[s] = Number(last.scores?.[s] ?? startPoints);
  }
  for (const ev of last.events || []) {
    if (ev.type === 'reach_accepted') {
      const a = Number(ev.actor ?? -1);
      if (a >= 0 && a < players) scores[a] -= 1000;
    } else if ((ev.type === 'hora' || ev.type === 'ryukyoku') && Array.isArray(ev.deltas)) {
      for (let s = 0; s < players; s++) {
        scores[s] += Number(ev.deltas[s] || 0);
      }
    }
  }
  return scores;
}

export function computeMiaiStars(avgLossPt: number, badRate: number): number {
  // Calibrated to Miai's 1.0..5.0 star scale (0.5 step):
  // avgLoss <= 0.025pt -> 5.0, ~0.05pt -> 4.0, ~0.10pt -> 3.0, ~0.18pt -> 2.0, >=0.28pt -> 1.0
  const raw = 5.0 - avgLossPt * 16.0 - Math.max(0, badRate - 0.03) * 4.0;
  const clamped = Math.max(1.0, Math.min(5.0, raw));
  return Math.round(clamped * 2) / 2;
}

export function computeMiaiSeatReport(rev: ReviewResultV1, seat: number): MiaiSeatReport {
  const players: 3 | 4 = rev.mode === '3p' ? 3 : 4;
  const bot = extractMiaiBotFromVersion(rev.model_version);
  const profile = getMiaiScoringProfile(players, bot);

  let decisions = 0;
  let agreementSum = 0;
  let exactMatches = 0;
  let doubtful = 0;
  let bad = 0;
  let bigBad = 0;
  let totalLoss = 0;
  let badLoss = 0;

  let wins = 0;
  let winPoints = 0;
  let dealIns = 0;
  let dealInPoints = 0;
  let riichi = 0;
  let callHands = 0;

  for (const rnd of rev.rounds || []) {
    let dealtInHand = false;
    let calledHand = false;
    for (const ev of rnd.events || []) {
      if (ev.type === 'hora' && Number(ev.actor ?? -1) === seat) {
        wins += 1;
        if (Array.isArray(ev.deltas)) winPoints += Number(ev.deltas[seat] || 0);
      } else if (ev.type === 'hora' && Number(ev.target ?? -1) === seat && Number(ev.actor ?? -1) !== seat) {
        if (Array.isArray(ev.deltas)) dealInPoints += Math.max(0, -Number(ev.deltas[seat] || 0));
        if (!dealtInHand) {
          dealIns += 1;
          dealtInHand = true;
        }
      } else if (ev.type === 'reach' && Number(ev.actor ?? -1) === seat) {
        riichi += 1;
      } else if (
        (ev.type === 'chi' || ev.type === 'pon' || ev.type === 'daiminkan') &&
        Number(ev.actor ?? -1) === seat &&
        !calledHand
      ) {
        callHands += 1;
        calledHand = true;
      }
    }

    for (const dec of rnd.decisions || []) {
      if (dec.seat !== seat) continue;
      if ((dec.candidates?.length ?? 0) < 2) continue;
      decisions += 1;
      agreementSum += decisionCloseness(dec);
      const loss = decisionPtLoss(dec, profile);
      const lossVal = loss ?? 0;
      totalLoss += lossVal;
      if (dec.actual_rank === 1) {
        exactMatches += 1;
      } else if (loss !== null) {
        if (lossVal >= MIAI_BIG_BLUNDER_PT) {
          bigBad += 1;
          bad += 1;
          badLoss += lossVal;
        } else if (lossVal >= MIAI_DOUBTFUL_PT) {
          bad += 1;
          badLoss += lossVal;
        } else {
          doubtful += 1;
        }
      } else {
        if (dec.severity === 'major' || dec.severity === 'critical') {
          bigBad += 1;
          bad += 1;
        } else if (dec.severity === 'bad' || Number(dec.prob ?? 1) < MIAI_BAD_MOVE_PROB) {
          bad += 1;
        } else {
          doubtful += 1;
        }
      }
    }
  }

  const finalScores = finalScoresFromReview(rev, players, profile.startPoints);
  const ranked = finalScores
    .map((sc, s) => ({ s, sc }))
    .sort((a, b) => b.sc - a.sc || a.s - b.s);
  const place = Math.max(1, ranked.findIndex((r) => r.s === seat) + 1);
  const finalScore = finalScores[seat] ?? profile.startPoints;
  const placeBonus = profile.placePoints[place - 1] ?? 0;
  const gameResultPt = Number(
    ((finalScore - profile.startPoints) / profile.pointsPerPt + placeBonus).toFixed(2),
  );
  const skillPt = Number((-totalLoss).toFixed(2));
  const luckPt = Number((gameResultPt - skillPt).toFixed(2));
  const avgLossPt = decisions > 0 ? totalLoss / decisions : 0;
  const matchRate = decisions > 0 ? agreementSum / decisions : 0;
  const badRate = decisions > 0 ? bad / decisions : 0;
  const bigBadRate = decisions > 0 ? bigBad / decisions : 0;
  const stars = computeMiaiStars(avgLossPt, badRate);
  const skillVerdict: 'good' | 'even' | 'bad' = stars >= 4.0 ? 'good' : stars <= 2.0 ? 'bad' : 'even';
  const luckVerdict: 'good' | 'even' | 'bad' = luckPt >= 20 ? 'good' : luckPt <= -20 ? 'bad' : 'even';
  const seatMeta = rev.seats?.[seat];

  return {
    seat,
    nickname: seatMeta?.nickname || `P${seat + 1}`,
    place,
    finalScore,
    decisions,
    matches: exactMatches,
    doubtful,
    bad,
    bigBad,
    matchRate,
    badRate,
    bigBadRate,
    avgLossPt,
    totalSkillLossPt: totalLoss,
    badTotalLossPt: badLoss,
    gameResultPt,
    skillPt,
    luckPt,
    stars,
    skillVerdict,
    luckVerdict,
    hands: rev.rounds?.length ?? 0,
    wins,
    winPoints,
    dealIns,
    dealInPoints,
    riichi,
    callHands,
    profile,
  };
}
