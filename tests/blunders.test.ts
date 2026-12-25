import { describe, expect, it } from 'vitest';
import { extractBlundersFromRecords, filterBlunders } from '../src/engines/blunders.ts';
import type { StoredReviewRecord } from '../src/storage/reviewLibrary.ts';

function makeRecord(id: string, modelVersion: string, engine: 'prism' | 'miai'): StoredReviewRecord {
  return {
    id,
    paipu_id: 'local-3p-demo',
    source_name: 'demo.json',
    mode: '3p',
    round_type: 3,
    model_version: modelVersion,
    engine,
    created_at: 1700000000000,
    seat_names: ['MainAcc', 'OtherPlayer', 'AltAcc'],
    round_count: 1,
    payload: {
      schema_version: 1,
      metric_type: engine === 'miai' ? 'prob' : 'ev',
      paipu_id: 'local-3p-demo',
      source_name: 'demo.json',
      mode: '3p',
      room_code: 0,
      round_type: 3,
      start_at: 1700000000,
      model_version: modelVersion,
      engine,
      seats: [
        { seat_id: 0, nickname: 'MainAcc' },
        { seat_id: 1, nickname: 'OtherPlayer' },
        { seat_id: 2, nickname: 'AltAcc' },
      ],
      rounds: [
        {
          round_idx: 0,
          round_no: 0,
          honba: 1,
          kyotaku: 0,
          oya: 0,
          scores: [35000, 35000, 35000],
          dora_markers: ['1m'],
          outcome: 'ryukyoku',
          events: [],
          decisions: [
            {
              step_idx: 12,
              turn: 4,
              seat: 0,
              category: 'discard',
              actual: '1m',
              best: '9m',
              best_ev: 0,
              actual_ev: -0.25,
              ev_loss: 0.25,
              norm_loss: 0.125,
              prob: 0.0005,
              best_prob: 0.88,
              actual_rank: 4,
              severity: 'major',
              candidates: [],
              context: { hand: ['1m', '9m', '2p'], drawn: '9m', melds: [], dora: ['1m'], scores: [35000, 35000, 35000], riichi_seats: [], remaining: 40 },
            },
            {
              step_idx: 15,
              turn: 5,
              seat: 1,
              category: 'discard',
              actual: 'P',
              best: 'C',
              best_ev: 0,
              actual_ev: -0.1,
              ev_loss: 0.1,
              norm_loss: 0.05,
              prob: 0.02,
              best_prob: 0.7,
              actual_rank: 3,
              severity: 'bad',
              candidates: [],
            },
            {
              step_idx: 18,
              turn: 6,
              seat: 2,
              category: 'discard',
              actual: '5pr',
              best: '9s',
              best_ev: 0,
              actual_ev: -0.35,
              ev_loss: 0.35,
              norm_loss: 0.175,
              prob: 0.00005,
              best_prob: 0.92,
              actual_rank: 5,
              severity: 'critical',
              led_to_deal_in: true,
              candidates: [],
            },
          ],
        },
      ],
    },
  };
}

describe('blunder extraction, multi-nickname filtering, and consensus grouping', () => {
  it('deduplicates cross-model blunders and filters by multiple nicknames (main + alt)', () => {
    const records = [
      makeRecord('r1', 'epsilon-prism-3p-u3-v413', 'prism'),
      makeRecord('r2', 'miai-3p-b', 'miai'),
    ];
    const all = extractBlundersFromRecords(records);
    expect(all).toHaveLength(3);
    expect(all.every((b) => b.consensusModels.length === 2)).toBe(true);

    const mine = filterBlunders(all, {
      nicknames: ['mainacc', 'AltAcc'],
      onlyMyNicknames: true,
      mode: '3p',
      severity: 'major',
      sort: 'loss',
    });
    expect(mine.map((b) => b.seatName)).toEqual(['AltAcc', 'MainAcc']);
  });
});
