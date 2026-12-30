import { describe, expect, it } from 'vitest';
import {
  getTileCycleCandidates,
  nextCycleTile,
  parseTileCycleKey,
} from '../src/editor/tileKeyboardCycle.ts';

describe('tileKeyboardCycle', () => {
  it('cycles digit 1 through 1m -> 1s -> 1p -> 1z(E) -> 1m in 4P', () => {
    const k = parseTileCycleKey({ code: 'Digit1', key: '1' });
    expect(k).toEqual({ kind: 'rank', rank: 1 });
    const cands = getTileCycleCandidates(k!, { is3p: false });
    expect(cands).toEqual(['1m', '1s', '1p', 'E']);

    let cur: string | null = null;
    cur = nextCycleTile(cur, cands);
    expect(cur).toBe('1m');
    cur = nextCycleTile(cur, cands);
    expect(cur).toBe('1s');
    cur = nextCycleTile(cur, cands);
    expect(cur).toBe('1p');
    cur = nextCycleTile(cur, cands);
    expect(cur).toBe('E');
    cur = nextCycleTile(cur, cands);
    expect(cur).toBe('1m');
  });

  it('cycles suit keys m/s/p/z through ranks and works with Korean IME via event.code', () => {
    const km = parseTileCycleKey({ code: 'KeyM', key: 'ㅡ' });
    expect(km).toEqual({ kind: 'suit', suit: 'm' });
    const mCands = getTileCycleCandidates(km!, { is3p: false });
    expect(mCands).toEqual(['1m', '2m', '3m', '4m', '5m', '6m', '7m', '8m', '9m']);
    expect(nextCycleTile(null, mCands)).toBe('1m');
    expect(nextCycleTile('1m', mCands)).toBe('2m');
    expect(nextCycleTile('5mr', mCands)).toBe('6m');
    expect(nextCycleTile('9m', mCands)).toBe('1m');

    const ks = parseTileCycleKey({ code: 'KeyS', key: 'ㄴ' });
    const sCands = getTileCycleCandidates(ks!, { is3p: false });
    expect(nextCycleTile('3m', sCands)).toBe('1s');
    expect(nextCycleTile('1s', sCands)).toBe('2s');

    const kz = parseTileCycleKey({ code: 'KeyZ', key: 'ㅋ' });
    const zCands = getTileCycleCandidates(kz!, { is3p: false });
    expect(zCands).toEqual(['E', 'S', 'W', 'N', 'P', 'F', 'C']);
    expect(nextCycleTile('C', zCands)).toBe('E');
  });

  it('respects 3P rules, digit 0 red fives, ranks 8-9 without honors, and skips unavailable tiles', () => {
    const k2 = parseTileCycleKey({ code: 'Numpad2', key: '2' })!;
    expect(getTileCycleCandidates(k2, { is3p: true })).toEqual(['2s', '2p', 'S']);

    const k8 = parseTileCycleKey({ code: 'Digit8', key: '8' })!;
    expect(getTileCycleCandidates(k8, { is3p: false })).toEqual(['8m', '8s', '8p']);

    const k0 = parseTileCycleKey({ code: 'Digit0', key: '0' })!;
    expect(getTileCycleCandidates(k0, { is3p: false })).toEqual(['5mr', '5sr', '5pr']);
    expect(getTileCycleCandidates(k0, { is3p: true })).toEqual(['5sr', '5pr']);
    expect(getTileCycleCandidates(k0, { is3p: false, akaEnabled: false })).toEqual([]);

    const k1Cands = getTileCycleCandidates({ kind: 'rank', rank: 1 }, { is3p: false });
    const avail = new Set(['1m', '1p', 'E']);
    expect(nextCycleTile('1m', k1Cands, (tc) => avail.has(tc))).toBe('1p');
  });

  it('ignores modifier shortcuts like Ctrl+M or Cmd+1', () => {
    expect(parseTileCycleKey({ code: 'KeyM', key: 'm', ctrlKey: true })).toBeNull();
    expect(parseTileCycleKey({ code: 'Digit1', key: '1', metaKey: true })).toBeNull();
    expect(parseTileCycleKey({ code: 'KeyS', key: 's', altKey: true })).toBeNull();
  });
});
