import { describe, expect, it } from 'vitest';
import {
  RiichiLiveGame,
  calcShanten,
  evaluateWin,
  getTenpaiWaits,
  tileKind,
} from '../src/play/riichiGame.ts';
import { matchCandidateToLegal } from '../src/play/liveAiPool.ts';

function countsFrom(tiles: string[]): Uint8Array {
  const c = new Uint8Array(34);
  for (const t of tiles) c[tileKind(t)]++;
  return c;
}

describe('RiichiLiveGame rules, scoring, and MJAI export', () => {
  it('computes tenpai waits accurately for pinfu ryanmen and chiitoi', () => {
    const hand = ['1m', '2m', '3m', '4p', '5p', '6p', '5s', '6s', '7s', '8s', '9s', 'E', 'E'];
    const c = countsFrom(hand);
    expect(calcShanten(c, 0)).toBe(0);
    const waits = getTenpaiWaits(c, 0, '4p');
    expect(waits).toEqual([tileKind('4s'), tileKind('7s')]);

    const chiitoi = ['1m', '1m', '3m', '3m', '5p', '5p', '7p', '7p', '9s', '9s', 'E', 'E', 'P'];
    expect(calcShanten(countsFrom(chiitoi), 0)).toBe(0);
    expect(getTenpaiWaits(countsFrom(chiitoi), 0, '4p')).toEqual([tileKind('P')]);
  });

  it('scores Riichi Pinfu Tsumo Tanyao Aka correctly', () => {
    const res = evaluateWin({
      hand13: ['2m', '3m', '4m', '4p', '5pr', '6p', '2s', '3s', '4s', '6s', '7s', '8p', '8p'],
      winTile: '5s',
      melds: [],
      mode: '4p',
      seatWind: 1,
      roundWind: 0,
      isTsumo: true,
      isRiichi: true,
      isDoubleRiichi: false,
      isIppatsu: false,
      isHaitei: false,
      isHoutei: false,
      isRinshan: false,
      isChankan: false,
      isFirstTurnWin: false,
      doraIndicators: ['1m'],
      uraIndicators: ['9s'],
      kitaCount: 0,
    });
    expect(res.valid).toBe(true);
    expect(res.yaku.some((y) => y.name === '리치')).toBe(true);
    expect(res.yaku.some((y) => y.name === '핑후')).toBe(true);
    expect(res.yaku.some((y) => y.name === '탕야오')).toBe(true);
    expect(res.yaku.some((y) => y.name === '멘젠 쯔모')).toBe(true);
    expect(res.akaCount).toBe(1);
    expect(res.doraCount).toBe(1); // 2m from 1m indicator
    expect(res.han).toBe(6);
    expect(res.basePoints).toBe(3000); // Haneman
  });

  it('plays a complete 4P single-round game to settlement and exports valid ParsedPaipu', () => {
    const game = new RiichiLiveGame({
      mode: '4p',
      matchLength: 'single',
      seatConfigs: [
        { seat: 0, name: 'Human', isHuman: true },
        { seat: 1, name: 'Miai B', isHuman: false },
        { seat: 2, name: 'Prism', isHuman: false },
        { seat: 3, name: 'PxR 7M', isHuman: false },
      ],
    });

    let guard = 0;
    while (game.phase !== 'round_end' && game.phase !== 'match_end' && guard++ < 600) {
      if (game.phase === 'own_turn') {
        const legal = game.getLegalActions(game.currentActor);
        const pick =
          legal.find((a) => a.kind === 'tsumo') ??
          legal.find((a) => a.kind === 'discard') ??
          legal[0];
        game.applyOwnAction(game.currentActor, pick);
      } else if (game.phase === 'reaction') {
        for (const s of [...game.pendingReactionSeats]) {
          if (game.phase !== 'reaction') break;
          const legal = game.getLegalActions(s);
          if (!legal.length) continue;
          const pick = legal.find((a) => a.kind === 'ron') ?? legal.find((a) => a.kind === 'pass') ?? legal[0];
          game.submitReaction(s, pick);
        }
      }
    }

    expect(game.phase).toBe('match_end');
    expect(game.completedRoundsEvents.length).toBe(1);
    const paipu = game.toParsedPaipu();
    expect(paipu.mode).toBe('4p');
    expect(paipu.rounds.length).toBe(1);
    expect(paipu.seats.map((s) => s.nickname)).toEqual(['Human', 'Miai B', 'Prism', 'PxR 7M']);
  });

  it('matches AI candidates cleanly to legal actions', () => {
    const legal = [
      { kind: 'discard' as const, actionStr: '5mr', tile: '5mr' },
      { kind: 'riichi' as const, actionStr: 'riichi:5mr', tile: '5mr' },
      { kind: 'pass' as const, actionStr: 'skip' },
    ];
    expect(matchCandidateToLegal([{ action: 'riichi:5m', prob: 0.9 }], legal).actionStr).toBe('riichi:5mr');
    expect(matchCandidateToLegal([{ action: 'none', prob: 0.8 }], legal).actionStr).toBe('skip');
  });
});
