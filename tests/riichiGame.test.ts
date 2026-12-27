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

  it('marks called river tiles, avoids remaining-count double counting, and accepts riichi when riichi discard is ponned', () => {
    const game = new RiichiLiveGame({
      mode: '4p',
      matchLength: 'single',
      seatConfigs: [
        { seat: 0, name: 'P0', isHuman: true },
        { seat: 1, name: 'P1', isHuman: false },
        { seat: 2, name: 'P2', isHuman: false },
        { seat: 3, name: 'P3', isHuman: false },
      ],
    });
    // Seat 0 is tenpai (waiting 4s/7s) and declares riichi discarding 'E'
    game.hands[0] = ['1m', '2m', '3m', '4p', '5p', '6p', '5s', '6s', '7s', '8s', '9s', 'P', 'P', 'E'];
    game.drawnTile[0] = 'E';
    game.hands[1] = ['E', 'E', '1p', '2p', '3p', '7m', '8m', '9m', '2s', '3s', '4s', 'C', 'F'];
    game.hands[2] = ['1m', '1m', '2m', '3m', '4m', '5m', '6m', '7m', '8m', '9m', '1s', '2s', '3s'];
    game.hands[3] = ['1p', '2p', '3p', '4p', '5p', '6p', '7p', '8p', '9p', '1s', '2s', '3s', '4s'];
    game.doraIndicators = ['9m'];
    game.currentActor = 0;
    game.phase = 'own_turn';

    const riichiAct = game.getLegalActions(0).find((a) => a.kind === 'riichi' && a.tile === 'E');
    expect(riichiAct).toBeDefined();
    game.applyOwnAction(0, riichiAct!);
    expect(game.phase).toBe('reaction');

    // Seat 1 calls Pon on Seat 0's riichi discard 'E'
    const ponAct = game.getLegalActions(1).find((a) => a.kind === 'pon');
    expect(ponAct).toBeDefined();
    for (const s of [...game.pendingReactionSeats]) {
      if (game.phase !== 'reaction') break;
      const legal = game.getLegalActions(s);
      if (s === 1) game.submitReaction(1, ponAct!);
      else game.submitReaction(s, legal.find((a) => a.kind === 'pass')!);
    }

    // Discarded 'E' is marked called in Seat 0's river (hidden in UI) and NOT double-counted
    expect(game.rivers[0]).toHaveLength(1);
    expect(game.rivers[0][0].called).toBe(true);
    expect(game.rivers[0].filter((r) => !r.called)).toHaveLength(0);
    // 3 copies of 'E' are visible in Seat 1's pon meld -> 1 copy remaining (not 0!)
    expect(game.getRemainingTileCount(tileKind('E'), 2)).toBe(1);
    // Seat 0's riichi must be accepted despite the declaration discard being called
    expect(game.kyotaku).toBe(1);
    expect(game.roundEvents.some((e) => e.type === 'reach_accepted' && e.actor === 0)).toBe(true);

    // Seat 0's next discard must be flagged riichi=true so a sideways tile appears in the visible river
    game.afterCall = false;
    game.hands[0].push('9p');
    game.drawnTile[0] = '9p';
    game.currentActor = 0;
    game.phase = 'own_turn';
    const nextDisc = game.getLegalActions(0).find((a) => a.kind === 'discard');
    expect(nextDisc).toBeDefined();
    game.applyOwnAction(0, nextDisc!);
    const visibleSeat0River = game.rivers[0].filter((r) => !r.called);
    expect(visibleSeat0River).toHaveLength(1);
    expect(visibleSeat0River[0].riichi).toBe(true);
  });

  it('detects furiten and no-yaku waits via getDiscardWaitAnalysis', () => {
    const game = new RiichiLiveGame({
      mode: '4p',
      matchLength: 'single',
      seatConfigs: [
        { seat: 0, name: 'Me', isHuman: true },
        { seat: 1, name: 'B1', isHuman: false },
        { seat: 2, name: 'B2', isHuman: false },
        { seat: 3, name: 'B3', isHuman: false },
      ],
    });
    // Open hand with 1 chi (123m) + 456p + 789s + 22p + 45s + discard 9m -> waiting on 3s/6s with NO yaku (1m/9s present -> no tanyao)
    game.hands[0] = ['4p', '5p', '6p', '7s', '8s', '9s', '2p', '2p', '4s', '5s', '9m'];
    game.melds[0] = [{ type: 'chi', tiles: ['1m', '2m', '3m'], called: '1m', from: 3, open: true }];
    game.rivers[0] = [{ tile: '3s', tsumogiri: false, riichi: false, called: false }];
    game.drawnTile[0] = '9m';
    game.currentActor = 0;
    game.phase = 'own_turn';

    const analysis = game.getDiscardWaitAnalysis(0, false).get('9m');
    expect(analysis).toBeDefined();
    expect(analysis!.furiten).toBe(true);
    expect(analysis!.allNoYaku).toBe(true);
    expect(analysis!.waits.map((w) => w.tile)).toEqual(['3s', '6s']);
  });

  it('reconstructs a playable mid-round game via fromReplayPrefix and exports in-progress rounds', () => {
    const events = [
      {
        type: 'start_kyoku',
        bakaze: 'E',
        dora_marker: '3p',
        kyoku: 2,
        honba: 1,
        kyotaku: 1,
        oya: 1,
        scores: [24000, 26000, 25000, 24000],
        tehais: [
          ['1m', '2m', '3m', '4m', '5m', '6m', '2p', '3p', '4p', '6s', '7s', '8s', 'E'],
          ['1p', '1p', '2p', '3p', '4p', '5p', '6p', '7p', '8p', '9p', 'S', 'S', 'W'],
          ['1s', '2s', '3s', '4s', '5s', '6s', '7s', '8s', '9s', 'P', 'P', 'F', 'C'],
          ['1m', '9m', '1p', '9p', '1s', '9s', 'E', 'S', 'W', 'N', 'P', 'F', 'C'],
        ],
      },
      { type: 'tsumo', actor: 1, pai: 'N' },
      { type: 'dahai', actor: 1, pai: 'N', tsumogiri: true },
      { type: 'tsumo', actor: 2, pai: '4m' },
      { type: 'dahai', actor: 2, pai: 'C', tsumogiri: false },
      { type: 'tsumo', actor: 3, pai: '2m' },
      { type: 'dahai', actor: 3, pai: '2m', tsumogiri: true },
      { type: 'tsumo', actor: 0, pai: 'E' },
    ];
    const g = RiichiLiveGame.fromReplayPrefix({
      mode: '4p',
      matchLength: 'single',
      seatConfigs: [
        { seat: 0, name: 'Me', isHuman: true },
        { seat: 1, name: 'B1', isHuman: false },
        { seat: 2, name: 'B2', isHuman: false },
        { seat: 3, name: 'B3', isHuman: false },
      ],
      events,
      humanSeat: 0,
    });
    expect(g.phase).toBe('own_turn');
    expect(g.currentActor).toBe(0);
    expect(g.honba).toBe(1);
    expect(g.kyotaku).toBe(1);
    expect(g.doraIndicators).toEqual(['3p']);
    expect(g.hands[0]).toHaveLength(14);
    expect(g.getLegalActions(0).some((a) => a.kind === 'discard')).toBe(true);

    // Mid-game export includes the in-progress round even when 0 rounds have completed
    const paipu = g.toParsedPaipu(true);
    expect(paipu.rounds).toHaveLength(1);
    expect(paipu.rounds[0].events.length).toBeGreaterThanOrEqual(events.length);
  });
});
