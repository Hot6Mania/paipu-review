import { describe, expect, it } from 'vitest';
import { classifySeverity, probToLosses, summarizeReviewSeats } from '../src/engines/summary.ts';
import type { ReviewDecision, ReviewResultV1 } from '../src/engines/types.ts';

function makeDec(seat: number, evLoss: number, actualRank: number, prob: number, sev: ReviewDecision['severity']): ReviewDecision {
  return {
    step_idx: 2,
    turn: 1,
    seat,
    category: 'discard',
    actual: '1m',
    best: actualRank === 1 ? '1m' : '9p',
    best_ev: 0,
    actual_ev: -evLoss,
    ev_loss: evLoss,
    prob,
    best_prob: Math.max(prob, 0.7),
    actual_rank: actualRank,
    severity: sev,
    candidates: [],
  };
}

describe('holo-tracker summary & grading formulas', () => {
  it('classifies Prism (ev) and Miai (prob) severities accurately', () => {
    expect(classifySeverity(0, '4p', { actualRank: 1, prob: 0.8, metricType: 'ev' })).toBe('match');
    expect(classifySeverity(0.06, '4p', { actualRank: 2, prob: 0.12, metricType: 'ev' })).toBe('minor');
    expect(classifySeverity(0.11, '4p', { actualRank: 3, prob: 0.05, metricType: 'ev' })).toBe('bad');
    expect(classifySeverity(0.22, '4p', { actualRank: 4, prob: 0.0005, metricType: 'ev' })).toBe('major');
    expect(classifySeverity(0.32, '4p', { actualRank: 5, prob: 0.0005, metricType: 'ev', ledToDealIn: true })).toBe('critical');
    expect(classifySeverity(0.32, '4p', { actualRank: 5, prob: 0.00005, metricType: 'ev' })).toBe('critical');

    // Miai prob metric (NLL / logit-gap units)
    const lossTop1 = probToLosses(0.75, 0.75, true, 0);
    expect(lossTop1.evLoss).toBe(0);
    const lossBlunder = probToLosses(0.85, 0.0005, false, 7.5);
    expect(lossBlunder.evLoss).toBeCloseTo(7.5, 4);
    expect(lossBlunder.normLoss).toBeCloseTo(7.5 * 0.00063, 5);
    expect(classifySeverity(lossBlunder.evLoss, '4p', { actualRank: 4, prob: 0.0005, metricType: 'prob' })).toBe('major');
  });

  it('computes per-seat ratings and S+~D grades for >= 10 decisions', () => {
    const decs: ReviewDecision[] = [];
    for (let i = 0; i < 12; i++) {
      decs.push(makeDec(0, 0, 1, 0.9, 'match'));
      decs.push(makeDec(1, 0.18, 4, 0.0005, 'major'));
    }
    const rev: ReviewResultV1 = {
      schema_version: 1,
      metric_type: 'ev',
      paipu_id: 'test-1',
      mode: '4p',
      room_code: 0,
      round_type: 3,
      start_at: 0,
      model_version: 'epsilon-prism-v760',
      engine: 'prism',
      seats: [
        { seat_id: 0, nickname: 'Ace' },
        { seat_id: 1, nickname: 'Blunder' },
        { seat_id: 2, nickname: 'Idle' },
        { seat_id: 3, nickname: 'Idle2' },
      ],
      rounds: [{ round_no: 0, honba: 0, kyotaku: 0, oya: 0, scores: [25000, 25000, 25000, 25000], events: [], decisions: decs }],
    };

    const sums = summarizeReviewSeats(rev);
    expect(sums[0].grade).toBe('S+');
    expect(sums[0].match_rate).toBe(100);
    expect(sums[1].grade).toBe('D');
    expect(sums[1].major_blunders).toBe(12);
    expect(sums[2].grade).toBeNull();
  });
});
