import { describe, expect, it } from 'vitest';
import {
  computeMiaiSeatReport,
  computeMiaiStars,
  decisionCloseness,
  extractMiaiBotFromVersion,
  getMiaiScoringProfile,
} from '../src/engines/miaiReport.ts';
import { inferPaipuShareLink } from '../src/parsers/mjai.ts';
import type { ReviewResultV1 } from '../src/engines/types.ts';

describe('Miai scoring & Luck/Skill report', () => {
  it('resolves bot profiles and 3P B scoring table accurately', () => {
    expect(extractMiaiBotFromVersion('miai-3p-b')).toBe('B');
    expect(extractMiaiBotFromVersion('miai-4p-h')).toBe('H');
    const p3b = getMiaiScoringProfile(3, 'B');
    expect(p3b.placePoints).toEqual([40, 0, -40]);
    expect(p3b.pointsPerPt).toBe(10500);
    expect(p3b.startPoints).toBe(35000);
  });

  it('decomposes final game pt into skill + luck and counts stats', () => {
    const rev: ReviewResultV1 = {
      schema_version: 1,
      metric_type: 'prob',
      paipu_id: 'local-3p-test',
      mode: '3p',
      room_code: 0,
      round_type: 3,
      start_at: 1700000000,
      model_version: 'miai-3p-b',
      engine: 'miai',
      seats: [
        { seat_id: 0, nickname: 'A' },
        { seat_id: 1, nickname: 'B' },
        { seat_id: 2, nickname: 'C' },
      ],
      rounds: [
        {
          round_idx: 0,
          round_no: 0,
          honba: 0,
          kyotaku: 0,
          oya: 0,
          scores: [35000, 35000, 35000],
          dora_markers: ['3s'],
          outcome: [],
          events: [
            { type: 'reach', actor: 1 },
            { type: 'reach_accepted', actor: 1 },
            { type: 'hora', actor: 1, target: 0, deltas: [-8000, 9000, 0] },
          ],
          decisions: [
            {
              step_idx: 1,
              turn: 2,
              seat: 1,
              category: 'discard',
              actual: '1p',
              best: '1p',
              best_ev: 0,
              actual_ev: 0,
              ev_loss: 0,
              pt_loss: 0,
              prob: 0.9,
              best_prob: 0.9,
              actual_rank: 1,
              facing_riichi: false,
              is_oya: false,
              is_all_last: false,
              led_to_deal_in: false,
              candidates: [
                { action: '1p', ev: 0, loss: 0, prob: 0.9, pt_loss: 0 },
                { action: '2p', ev: -1, loss: 1, prob: 0.1, pt_loss: 0.5 },
              ],
            },
            {
              step_idx: 2,
              turn: 5,
              seat: 1,
              category: 'discard',
              actual: '9s',
              best: '1p',
              best_ev: 0,
              actual_ev: -2,
              ev_loss: 2,
              pt_loss: 1.5,
              prob: 0.005,
              best_prob: 0.85,
              actual_rank: 2,
              facing_riichi: false,
              is_oya: false,
              is_all_last: false,
              led_to_deal_in: false,
              candidates: [
                { action: '1p', ev: 0, loss: 0, prob: 0.85, pt_loss: 0 },
                { action: '9s', ev: -2, loss: 2, prob: 0.005, pt_loss: 1.5 },
              ],
            },
          ],
        },
      ],
    };

    const rep = computeMiaiSeatReport(rev, 1);
    expect(rep.place).toBe(1);
    expect(rep.finalScore).toBe(43000);
    expect(rep.decisions).toBe(2);
    expect(rep.matches).toBe(1);
    // Closeness agreement: (1.0 + 0.005/0.85) / 2
    expect(rep.matchRate).toBeCloseTo((1 + 0.005 / 0.85) / 2, 4);
    expect(decisionCloseness(rev.rounds[0].decisions[1])).toBeCloseTo(0.005 / 0.85, 4);
    expect(rep.bad).toBe(1);
    expect(rep.bigBad).toBe(1);
    expect(rep.wins).toBe(1);
    expect(rep.riichi).toBe(1);
    expect(rep.skillPt).toBe(-1.5);
    expect(rep.gameResultPt).toBeCloseTo(40 + 8000 / 10500, 1);
    expect(rep.skillPt + rep.luckPt).toBeCloseTo(rep.gameResultPt, 1);
    expect(computeMiaiStars(0.051, 0.06)).toBe(4.0);
  });

  it('infers shareable paipu links from source names and refs', () => {
    expect(inferPaipuShareLink('261226-f0c30b80-8f0c-435f-bc86-6a5586ee602a.json')).toBe(
      'https://game.mahjongsoul.com/?paipu=261226-f0c30b80-8f0c-435f-bc86-6a5586ee602a',
    );
    expect(inferPaipuShareLink('dbuach902h9dub5gkd6g', 3)).toBe('dbuach902h9dub5gkd6g@3');
    expect(inferPaipuShareLink('2025010100gm-00a9-0000-12345678.json', 2)).toBe(
      'https://tenhou.net/0/?log=2025010100gm-00a9-0000-12345678&tw=2',
    );
    expect(inferPaipuShareLink('local-3p-8ecd0e87')).toBeUndefined();
  });
});
