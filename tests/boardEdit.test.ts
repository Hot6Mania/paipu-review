import { describe, expect, it } from 'vitest';
import { mutateEventsForBoardEdit } from '../src/engines/boardEdit.ts';
import type { MjaiEvent } from '../src/engines/types.ts';

function sample4pEvents(): MjaiEvent[] {
  return [
    {
      type: 'start_kyoku',
      bakaze: 'E',
      dora_marker: '3p',
      kyoku: 1,
      honba: 0,
      kyotaku: 0,
      oya: 0,
      scores: [25000, 25000, 25000, 25000],
      tehais: [
        ['1m', '2m', '3m', '4p', '5pr', '6p', '7s', '8s', '9s', 'E', 'E', 'P', 'C'],
        ['1m', '1m', '2m', '3m', '4m', '5m', '6m', '7m', '8m', '9m', 'S', 'W', 'N'],
        ['1p', '2p', '3p', '4p', '5p', '6p', '7p', '8p', '9p', '1s', '2s', '3s', 'F'],
        ['2s', '3s', '4s', '5sr', '6s', '7s', '8s', '9s', 'P', 'F', 'C', 'W', 'N'],
      ],
    },
    { type: 'tsumo', actor: 0, pai: '5m' },
    { type: 'dahai', actor: 0, pai: 'C', tsumogiri: false },
  ];
}

function sample3pEvents(): MjaiEvent[] {
  return [
    {
      type: 'start_kyoku',
      bakaze: 'E',
      dora_marker: '1m',
      kyoku: 1,
      honba: 0,
      kyotaku: 0,
      oya: 0,
      scores: [35000, 35000, 35000],
      tehais: [
        ['1m', '9m', '1p', '2p', '3p', '5pr', '6p', '7p', '2s', '3s', '4s', 'P', 'C'],
        ['1p', '2p', '3p', '4p', '5p', '6p', '7p', '8p', '9p', '1s', '2s', '3s', 'E'],
        ['1s', '2s', '3s', '4s', '5sr', '6s', '7s', '8s', '9s', 'S', 'W', 'F', 'C'],
      ],
    },
    { type: 'tsumo', actor: 0, pai: '9s' },
    { type: 'dahai', actor: 0, pai: '1m', tsumogiri: false },
  ];
}

describe('boardEdit What-If mutations', () => {
  it('mutates 4P hand tile, dora, and scores cleanly while preserving tile counts', () => {
    const events = sample4pEvents();
    const { prefix, before, after } = mutateEventsForBoardEdit(events, {
      seat: 0,
      stepIdx: 2,
      edits: {
        hand: [{ old_tile: 'C', new_tile: '5mr' }],
        dora: [{ dora_idx: 0, new_tile: '9p' }],
        scores: [30000, 25000, 25000, 20000],
        honba: 2,
        kyotaku: 1,
      },
      pnum: 4,
    });

    expect(prefix).toHaveLength(2);
    expect(before.hands[0]).toContain('C');
    expect(after.hands[0]).toContain('5mr');
    expect(after.hands[0]).not.toContain('C');
    expect(after.dora).toEqual(['9p']);
    expect(after.scores).toEqual([30000, 25000, 25000, 20000]);
    expect(after.honba).toBe(2);
    expect(after.kyotaku).toBe(1);
  });

  it('mutates 3P hand tiles and rejects invalid 2m..8m tiles in 3P', () => {
    const events = sample3pEvents();
    const ok = mutateEventsForBoardEdit(events, {
      seat: 0,
      stepIdx: 2,
      edits: { hand: [{ old_tile: '1m', new_tile: 'F' }] },
      pnum: 3,
    });
    expect(ok.after.hands[0]).toContain('F');
    expect(ok.after.hands[0]).not.toContain('1m');

    expect(() =>
      mutateEventsForBoardEdit(events, {
        seat: 0,
        stepIdx: 2,
        edits: { hand: [{ old_tile: '1m', new_tile: '5m' }] },
        pnum: 3,
      }),
    ).toThrow();
  });

  it('enforces the 4-copy visible+POV cap and duplicate red-five guard', () => {
    const events = sample4pEvents();
    // Seat 0 already has 5pr -> adding another 5pr must throw
    expect(() =>
      mutateEventsForBoardEdit(events, {
        seat: 0,
        stepIdx: 2,
        edits: { hand: [{ old_tile: 'P', new_tile: '5pr' }] },
        pnum: 4,
      }),
    ).toThrow(/적도라/);

    // Seat 0 already has two E -> changing three tiles to E creates 5 E (>4) -> must throw
    expect(() =>
      mutateEventsForBoardEdit(events, {
        seat: 0,
        stepIdx: 2,
        edits: {
          hand: [
            { old_tile: '1m', new_tile: 'E' },
            { old_tile: '2m', new_tile: 'E' },
            { old_tile: '3m', new_tile: 'E' },
          ],
        },
        pnum: 4,
      }),
    ).toThrow(/4장 제한/);
  });
});
