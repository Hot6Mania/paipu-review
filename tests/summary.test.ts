import { describe, expect, it } from 'vitest';
import { classifySeverity, probToLosses, recalibrateReview, summarizeReviewSeats } from '../src/engines/summary.ts';
import type { ReviewDecision, ReviewResultV1 } from '../src/engines/types.ts';

function makeDec(seat: number, evLoss: number, actualRank: number, prob: number, sev?: ReviewDecision['severity']): ReviewDecision {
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
    candidates: [
      { action: '9p', ev: 0, loss: 0, prob: 0.7 },
      { action: '1m', ev: -evLoss, loss: evLoss, prob },
    ],
  };
}

describe('holo-tracker Prism & official Miai summary/grading formulas', () => {
  it('classifies Prism (ev) with holo-tracker thresholds and Miai (prob) with official 1% blunder cutoff', () => {
    // Prism (ev): holo-tracker thresholds (prob < 10% -> bad, tie guard norm < 0.0003)
    expect(classifySeverity(0, '4p', { actualRank: 1, prob: 0.8, metricType: 'ev' })).toBe('match');
    expect(classifySeverity(0.002, '4p', { actualRank: 2, prob: 0.12, metricType: 'ev' })).toBe('minor');
    expect(classifySeverity(0.0004, '4p', { actualRank: 2, prob: 0.05, metricType: 'ev' })).toBe('minor'); // norm 0.00024 < 0.0003 guard
    expect(classifySeverity(0.002, '4p', { actualRank: 3, prob: 0.05, metricType: 'ev' })).toBe('bad'); // norm 0.0012 >= 0.0003
    expect(classifySeverity(0.006, '4p', { actualRank: 4, prob: 0.0005, metricType: 'ev' })).toBe('major');
    expect(classifySeverity(0.015, '4p', { actualRank: 5, prob: 0.0005, metricType: 'ev', ledToDealIn: true })).toBe('critical');
    expect(classifySeverity(0.015, '4p', { actualRank: 5, prob: 0.00005, metricType: 'ev' })).toBe('critical');

    // Prism fallback without prob: holo-tracker BAD=0.0012, MAJOR=0.0036, CRIT=0.009
    expect(classifySeverity(0.0022, '4p', { actualRank: 2, metricType: 'ev' })).toBe('bad');
    expect(classifySeverity(0.0065, '4p', { actualRank: 3, metricType: 'ev' })).toBe('major');
    expect(classifySeverity(0.016, '4p', { actualRank: 4, metricType: 'ev' })).toBe('critical');

    // Miai (prob): official BAD_MOVE = 0.01 (1%)
    expect(classifySeverity(2.5, '4p', { actualRank: 2, prob: 0.05, metricType: 'prob' })).toBe('minor'); // 5% >= 1% -> NOT blunder
    expect(classifySeverity(4.5, '4p', { actualRank: 3, prob: 0.005, metricType: 'prob' })).toBe('bad'); // 0.5% < 1% -> blunder

    // PxR (prob, T=1.0 softmax): 10% bad, 2% major, 0.5% critical
    expect(classifySeverity(1.34, '4p', { actualRank: 2, prob: 0.1937, metricType: 'prob', engine: 'pxr' })).toBe('minor');
    expect(classifySeverity(2.48, '4p', { actualRank: 3, prob: 0.0526, metricType: 'prob', engine: 'pxr' })).toBe('bad');
    expect(classifySeverity(3.6, '4p', { actualRank: 4, prob: 0.015, metricType: 'prob', engine: 'pxr' })).toBe('major');
    expect(classifySeverity(3.6, '4p', { actualRank: 4, prob: 0.015, metricType: 'prob', engine: 'pxr', ledToDealIn: true })).toBe('critical');
    expect(classifySeverity(5.2, '4p', { actualRank: 5, prob: 0.003, metricType: 'prob', engine: 'pxr' })).toBe('critical');
    const lossTop1 = probToLosses(0.75, 0.75, true, 0);
    expect(lossTop1.evLoss).toBe(0);
    const lossBlunder = probToLosses(0.85, 0.0005, false, 7.5);
    expect(lossBlunder.evLoss).toBeCloseTo(7.5, 4);
    expect(lossBlunder.normLoss).toBeCloseTo(7.5 * 0.00063, 5);
    expect(classifySeverity(lossBlunder.evLoss, '4p', { actualRank: 4, prob: 0.0005, metricType: 'prob' })).toBe('major');
  });

  it('computes per-seat ratings and S+~D grades with holo-tracker RATING_ALPHA=350 and skips forced 1-choice Miai turns', () => {
    const decs: ReviewDecision[] = [];
    for (let i = 0; i < 12; i++) {
      decs.push(makeDec(0, 0, 1, 0.9, 'match'));
      decs.push(makeDec(1, 0.008, 4, 0.0005, 'major'));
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

    // Miai recalibration: 5% prob moves become minor (not bad), forced single-choice turns skipped
    const miaiRev: ReviewResultV1 = {
      schema_version: 1,
      metric_type: 'prob',
      paipu_id: 'miai-1',
      mode: '4p',
      room_code: 0,
      round_type: 3,
      start_at: 0,
      model_version: 'miai-c',
      engine: 'miai',
      seats: [{ seat_id: 0, nickname: 'Me' }],
      rounds: [
        {
          round_no: 0,
          honba: 0,
          kyotaku: 0,
          oya: 0,
          scores: [25000, 25000, 25000, 25000],
          events: [],
          decisions: [
            makeDec(0, 2.5, 2, 0.05, 'bad'), // legacy 'bad' at 5% -> recalibrates to 'minor'
            makeDec(0, 5.0, 3, 0.004, 'bad'), // 0.4% < 1% -> stays 'bad'
            {
              ...makeDec(0, 0, 1, 1.0, 'match'),
              candidates: [{ action: '9p', ev: 0, loss: 0, prob: 1.0 }], // forced 1-choice -> excluded
            },
          ],
        },
      ],
    };
    recalibrateReview(miaiRev);
    expect(miaiRev.seat_summaries?.[0].decisions).toBe(2);
    expect(miaiRev.seat_summaries?.[0].bad_moves).toBe(1);
    expect(miaiRev.rounds[0].decisions[0].severity).toBe('minor');
    expect(miaiRev.rounds[0].decisions[1].severity).toBe('bad');
  });

  it('calibrates PxR S+~D grade cutoffs so 10-blunder games do not receive S+', () => {
    const buildPxrGame = (badCount: number, majorCount: number, minorCount: number, total = 100): ReviewResultV1 => {
      const decs: ReviewDecision[] = [];
      const matchCount = total - badCount - majorCount - minorCount;
      for (let i = 0; i < matchCount; i++) decs.push(makeDec(0, 0, 1, 0.75));
      for (let i = 0; i < minorCount; i++) decs.push(makeDec(0, 1.1, 2, 0.25));
      for (let i = 0; i < badCount; i++) decs.push(makeDec(0, 2.5, 3, 0.05));
      for (let i = 0; i < majorCount; i++) decs.push(makeDec(0, 4.2, 4, 0.01));
      return {
        schema_version: 1,
        metric_type: 'prob',
        paipu_id: 'pxr-grade-test',
        mode: '4p',
        room_code: 0,
        round_type: 3,
        start_at: 0,
        model_version: 'pxr-v1',
        engine: 'pxr',
        seats: [{ seat_id: 0, nickname: 'Player' }],
        rounds: [{ round_no: 0, honba: 0, kyotaku: 0, oya: 0, scores: [25000, 25000, 25000, 25000], events: [], decisions: decs }],
      };
    };

    // Near-flawless top PxR game (1 blunder, 0 major, 88% match -> ~94+ rating) -> S+
    const godSum = summarizeReviewSeats(buildPxrGame(1, 0, 11, 100), { forceReclassify: true })[0];
    expect(godSum.bad_moves).toBe(1);
    expect(godSum.grade).toBe('S+');

    // Very strong game (2 bad, 0 major, 84% match -> ~88 rating) -> S (NOT free S+)
    const strongSum = summarizeReviewSeats(buildPxrGame(2, 0, 14, 100), { forceReclassify: true })[0];
    expect(strongSum.grade).toBe('S');

    // Good game (3 bad, 0 major, 79% match -> ~83 rating) -> S-
    const goodSum = summarizeReviewSeats(buildPxrGame(3, 0, 18, 100), { forceReclassify: true })[0];
    expect(goodSum.grade).toBe('S-');

    // 10-blunder game (8 bad + 2 major, 68% match) -> B (strictly penalized, NOT S+/S/S-/A)
    const tenBlunderSum = summarizeReviewSeats(buildPxrGame(8, 2, 22, 100), { forceReclassify: true })[0];
    expect(tenBlunderSum.bad_moves).toBe(10);
    expect(tenBlunderSum.major_blunders).toBe(2);
    expect(['B', 'C']).toContain(tenBlunderSum.grade);

    // Heavy blunder game (12 bad + 8 major, 52% match) -> D
    const roughSum = summarizeReviewSeats(buildPxrGame(12, 8, 28, 100), { forceReclassify: true })[0];
    expect(roughSum.grade).toBe('D');
  });

  it('calibrates Miai (1% blunder cutoff + pt_loss severity) S+~D grade cutoffs to align with Prism/PxR', () => {
    const makeMiaiDec = (
      evLoss: number,
      actualRank: number,
      prob: number,
      ptLoss: number,
      ledToDealIn = false,
    ): ReviewDecision => ({
      ...makeDec(0, evLoss, actualRank, prob),
      pt_loss: ptLoss,
      led_to_deal_in: ledToDealIn,
    });

    // Sub-1.0pt sharp-softmax disagreement stays 'bad' (not inflated to 'major'/'critical');
    // >=1.0pt becomes 'major' (official Miai big blunder), >=2.0pt or >=1.0pt deal-in becomes 'critical'.
    expect(
      classifySeverity(10.5, '4p', { actualRank: 3, prob: 0.00003, ptLoss: 0.45, metricType: 'prob', engine: 'miai' }),
    ).toBe('bad');
    expect(
      classifySeverity(18.0, '4p', { actualRank: 4, prob: 0.00001, ptLoss: 1.35, metricType: 'prob', engine: 'miai' }),
    ).toBe('major');
    expect(
      classifySeverity(25.0, '4p', { actualRank: 4, prob: 0.00001, ptLoss: 2.3, metricType: 'prob', engine: 'miai' }),
    ).toBe('critical');
    expect(
      classifySeverity(16.0, '4p', {
        actualRank: 4,
        prob: 0.00005,
        ptLoss: 1.2,
        ledToDealIn: true,
        metricType: 'prob',
        engine: 'miai',
      }),
    ).toBe('critical');

    const buildMiaiGame = (
      badCount: number,
      majorCount: number,
      criticalCount: number,
      minorCount: number,
      total = 150,
    ): ReviewResultV1 => {
      // Realistic Miai B/C/H decision distribution (minor prob/best_prob = 0.28/0.70 = 0.40,
      // minor ptLoss ~0.012, bad ptLoss ~0.28, major ptLoss ~1.22, critical ptLoss ~2.4).
      const decs: ReviewDecision[] = [];
      const matchCount = total - badCount - majorCount - criticalCount - minorCount;
      for (let i = 0; i < matchCount; i++) decs.push(makeMiaiDec(0, 1, 0.9, 0));
      for (let i = 0; i < minorCount; i++) decs.push(makeMiaiDec(0.9, 2, 0.28, 0.012));
      for (let i = 0; i < badCount; i++) decs.push(makeMiaiDec(9.5, 3, 0.0004, 0.28));
      for (let i = 0; i < majorCount; i++) decs.push(makeMiaiDec(18.0, 4, 0.00002, 1.22));
      for (let i = 0; i < criticalCount; i++) decs.push(makeMiaiDec(28.0, 5, 0.00001, 2.4));
      return {
        schema_version: 1,
        metric_type: 'prob',
        paipu_id: 'miai-grade-test',
        mode: '4p',
        room_code: 0,
        round_type: 3,
        start_at: 0,
        model_version: 'miai-b',
        engine: 'miai',
        seats: [{ seat_id: 0, nickname: 'Player' }],
        rounds: [{ round_no: 0, honba: 0, kyotaku: 0, oya: 0, scores: [25000, 25000, 25000, 25000], events: [], decisions: decs }],
      };
    };

    // ~2.7% bad (4 bad, 0 major, 84% match out of 150) -> S+ (~<=3% blunder tier)
    const godSum = summarizeReviewSeats(buildMiaiGame(4, 0, 0, 20, 150), { forceReclassify: true })[0];
    expect(godSum.bad_moves).toBe(4);
    expect(godSum.major_blunders).toBe(0);
    expect(godSum.grade).toBe('S+');

    // ~5.3% bad (7 bad + 1 major, 80% match out of 150) -> S (5.5~6% tier)
    const sTierSum = summarizeReviewSeats(buildMiaiGame(7, 1, 0, 22, 150), { forceReclassify: true })[0];
    expect(sTierSum.bad_moves).toBe(8);
    expect(sTierSum.major_blunders).toBe(1);
    expect(sTierSum.grade).toBe('S');

    // ~8.0% bad (11 bad + 1 major, 77.3% match out of 150) -> S- (~8~8.8% tier)
    const sMinusSum = summarizeReviewSeats(buildMiaiGame(11, 1, 0, 22, 150), { forceReclassify: true })[0];
    expect(sMinusSum.grade).toBe('S-');

    // Regression: real Miai B 219-decision profile (166 exact, 33 minor, 19 bad + 1 major = 9.13% bad) -> A
    const realNinePctSum = summarizeReviewSeats(buildMiaiGame(19, 1, 0, 33, 219), { forceReclassify: true })[0];
    expect(realNinePctSum.bad_move_rate).toBe(9.13);
    expect(realNinePctSum.grade).toBe('A');

    // ~15.3% bad (20 bad + 3 major, 67% match out of 150) -> B
    const bTierSum = summarizeReviewSeats(buildMiaiGame(20, 3, 0, 26, 150), { forceReclassify: true })[0];
    expect(bTierSum.grade).toBe('B');

    // ~24% bad (27 bad + 6 major + 3 critical out of 150) -> D
    const roughSum = summarizeReviewSeats(buildMiaiGame(27, 6, 3, 28, 150), { forceReclassify: true })[0];
    expect(roughSum.grade).toBe('D');
  });

  it('calibrates Prism (ev) 4P and 3P cutoffs to align with Miai/PxR without inflation', () => {
    const buildPrismGame = (
      mode: '4p' | '3p',
      badCount: number,
      majorCount: number,
      minorCount: number,
      total = 150,
    ): ReviewResultV1 => {
      const decs: ReviewDecision[] = [];
      const matchCount = total - badCount - majorCount - minorCount;
      const evScale = mode === '3p' ? 1.6 : 1.0;
      for (let i = 0; i < matchCount; i++) decs.push(makeDec(0, 0, 1, 0.85));
      for (let i = 0; i < minorCount; i++) decs.push(makeDec(0, 0.0007 * evScale, 2, 0.25));
      for (let i = 0; i < badCount; i++) decs.push(makeDec(0, 0.0048 * evScale, 3, 0.04));
      for (let i = 0; i < majorCount; i++) decs.push(makeDec(0, 0.011 * evScale, 4, 0.0006));
      return {
        schema_version: 1,
        metric_type: 'ev',
        paipu_id: `prism-${mode}-grade-test`,
        mode,
        room_code: 0,
        round_type: 3,
        start_at: 0,
        model_version: mode === '3p' ? 'epsilon-prism-3p-u3-v413' : 'epsilon-prism-v760',
        engine: 'prism',
        seats: [{ seat_id: 0, nickname: 'Player' }],
        rounds: [{ round_no: 0, honba: 0, kyotaku: 0, oya: 0, scores: mode === '3p' ? [35000, 35000, 35000] : [25000, 25000, 25000, 25000], events: [], decisions: decs }],
      };
    };

    // 4P: ~1.3% bad, 0 major -> S+
    expect(summarizeReviewSeats(buildPrismGame('4p', 2, 0, 20, 150), { forceReclassify: true })[0].grade).toBe('S+');
    // 4P: ~3.3% bad, 0 major -> S (NOT free S+)
    expect(summarizeReviewSeats(buildPrismGame('4p', 5, 0, 30, 150), { forceReclassify: true })[0].grade).toBe('S');
    // 4P: ~6.0% bad (7 bad + 2 major) -> A (previously inflated to S/S-)
    expect(summarizeReviewSeats(buildPrismGame('4p', 7, 2, 36, 150), { forceReclassify: true })[0].grade).toBe('A');
    // 4P: ~9.3% bad (10 bad + 4 major) -> B
    expect(summarizeReviewSeats(buildPrismGame('4p', 10, 4, 38, 150), { forceReclassify: true })[0].grade).toBe('B');

    // 3P: ~2.0% bad, 0 major -> S+
    expect(summarizeReviewSeats(buildPrismGame('3p', 3, 0, 22, 150), { forceReclassify: true })[0].grade).toBe('S+');
    // 3P: ~8.0% bad (10 bad + 2 major) -> A (not inflated to S-)
    expect(summarizeReviewSeats(buildPrismGame('3p', 10, 2, 34, 150), { forceReclassify: true })[0].grade).toBe('A');
    // 3P: ~11.3% bad (13 bad + 4 major) -> B
    expect(summarizeReviewSeats(buildPrismGame('3p', 13, 4, 36, 150), { forceReclassify: true })[0].grade).toBe('B');
  });
});
