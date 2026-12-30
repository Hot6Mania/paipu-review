import { describe, expect, it } from 'vitest';
import { isDecisionAtOrAfterReviewStart } from '../src/engines/summary.ts';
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

  it('preserves permanent riichi furiten (영구후리텐) and temp furiten across fromReplayPrefix Play On', () => {
    // Seat 0 declares Riichi waiting on 3p / 6p (hand: 123m 456m 45p 789s EE, discard 9m).
    // Seat 1 discards 3p -> Seat 0 passes (minogashi) -> permanent riichi furiten!
    // Later Seat 2 discards 6p -> Seat 0 MUST NOT be able to declare Ron.
    const baseEvents = [
      {
        type: 'start_kyoku',
        bakaze: 'E',
        dora_marker: '1s',
        kyoku: 1,
        honba: 0,
        kyotaku: 0,
        oya: 0,
        scores: [25000, 25000, 25000, 25000],
        tehais: [
          ['1m', '2m', '3m', '4m', '5m', '6m', '4p', '5p', '7s', '8s', '9s', 'E', 'E'],
          ['1p', '1p', '2p', '3p', '7p', '8p', '9p', '1s', '2s', '3s', 'S', 'S', 'W'],
          ['2m', '3m', '4m', '6p', '7p', '8p', '2s', '3s', '4s', '5s', 'P', 'P', 'F'],
          ['1m', '9m', '1p', '9p', '1s', '9s', 'E', 'S', 'W', 'N', 'P', 'F', 'C'],
        ],
      },
      { type: 'tsumo', actor: 0, pai: '9m' },
      { type: 'reach', actor: 0 },
      { type: 'dahai', actor: 0, pai: '9m', tsumogiri: true },
      { type: 'reach_accepted', actor: 0 },
      // Seat 1 discards Seat 0's winning tile 3p, and Seat 0 passes (minogashi)
      { type: 'tsumo', actor: 1, pai: 'C' },
      { type: 'dahai', actor: 1, pai: '3p', tsumogiri: false },
      // Seat 2 draws and discards Seat 0's other winning tile 6p
      { type: 'tsumo', actor: 2, pai: 'N' },
      { type: 'dahai', actor: 2, pai: '6p', tsumogiri: false },
    ];
    const seatConfigs = [
      { seat: 0, name: 'Me', isHuman: true },
      { seat: 1, name: 'B1', isHuman: false },
      { seat: 2, name: 'B2', isHuman: false },
      { seat: 3, name: 'B3', isHuman: false },
    ];

    // 1) Continuing RIGHT ON Seat 1's 3p discard (before minogashi): Ron IS allowed
    const beforeMinogashi = RiichiLiveGame.fromReplayPrefix({
      mode: '4p',
      matchLength: 'single',
      seatConfigs,
      events: baseEvents.slice(0, 7),
      humanSeat: 0,
    });
    expect(beforeMinogashi.furitenRiichi[0]).toBe(false);
    expect(beforeMinogashi.phase).toBe('reaction');
    expect(beforeMinogashi.getLegalActions(0).some((a) => a.kind === 'ron')).toBe(true);

    // 2) Continuing ON Seat 2's 6p discard (AFTER Seat 0 passed 3p): permanent riichi furiten blocks Ron!
    const afterMinogashi = RiichiLiveGame.fromReplayPrefix({
      mode: '4p',
      matchLength: 'single',
      seatConfigs,
      events: baseEvents,
      humanSeat: 0,
    });
    expect(afterMinogashi.riichi[0]).toBe(true);
    expect(afterMinogashi.furitenRiichi[0]).toBe(true);
    expect(afterMinogashi.getLegalActions(0).some((a) => a.kind === 'ron')).toBe(false);

    // 3) Continuing even later on Seat 0's own tsumo turn: furitenRiichi remains true & wait analysis shows furiten,
    //    and a subsequent opponent discard of 6p STILL blocks Ron!
    const laterEvents = [
      ...baseEvents,
      { type: 'tsumo', actor: 3, pai: '8m' },
      { type: 'dahai', actor: 3, pai: '8m', tsumogiri: true },
      { type: 'tsumo', actor: 0, pai: '7m' },
    ];
    const laterGame = RiichiLiveGame.fromReplayPrefix({
      mode: '4p',
      matchLength: 'single',
      seatConfigs,
      events: laterEvents,
      humanSeat: 0,
    });
    expect(laterGame.furitenRiichi[0]).toBe(true);
    const discardWaitInfo = laterGame.getDiscardWaitAnalysis(0).get('7m');
    expect(discardWaitInfo?.furiten).toBe(true);
    // Discard tsumogiri 7m -> Seat 1 draws and discards 6p -> Seat 0 must NOT get Ron option
    laterGame.applyOwnAction(0, { kind: 'discard', actionStr: 'discard:7m', tile: '7m', tsumogiri: true });
    expect(laterGame.getCurrentWaitAnalysis(0)?.furiten).toBe(true);
    if (laterGame.phase === 'reaction') {
      for (const s of [...laterGame.pendingReactionSeats]) {
        laterGame.submitReaction(s, { kind: 'pass', actionStr: 'pass' });
      }
    }
    expect(laterGame.phase).toBe('own_turn');
    expect(laterGame.currentActor).toBe(1);
    // Force Seat 1 to hold and discard 6p
    laterGame.hands[1].push('6p');
    laterGame.applyOwnAction(1, { kind: 'discard', actionStr: 'discard:6p', tile: '6p', tsumogiri: false });
    expect(laterGame.getLegalActions(0).some((a) => a.kind === 'ron')).toBe(false);
  });

  it('enforces Mahjong Soul riichi wall limit (< players cannot riichi) and abortive draws (suufonrenda / suuchariichi)', () => {
    const mkGame = () =>
      new RiichiLiveGame({
        mode: '4p',
        matchLength: 'east',
        seatConfigs: [
          { seat: 0, name: 'P0', isHuman: true },
          { seat: 1, name: 'P1', isHuman: false },
          { seat: 2, name: 'P2', isHuman: false },
          { seat: 3, name: 'P3', isHuman: false },
        ],
      });

    // 1. Cannot riichi when remaining wall < 4 (no next tsumo turn)
    const g1 = mkGame();
    g1.hands[0] = ['1m', '2m', '3m', '4p', '5p', '6p', '5s', '6s', '7s', '8s', '9s', 'P', 'P', 'E'];
    g1.drawnTile[0] = 'E';
    g1.currentActor = 0;
    g1.phase = 'own_turn';
    g1.wall = ['1m', '2m', '3m']; // only 3 tiles left -> seat 0 will NOT draw again
    expect(g1.canDeclareRiichi(0)).toBe(false);
    expect(g1.getLegalActions(0).some((a) => a.kind === 'riichi')).toBe(false);
    // Even if forced into applyOwnAction, illegal riichi must downgrade to plain discard (no reach event)
    g1.applyOwnAction(0, { kind: 'riichi', actionStr: 'riichi:E', tile: 'E' });
    expect(g1.riichi[0]).toBe(false);
    expect(g1.roundEvents.some((e) => e.type === 'reach')).toBe(false);

    // 2. Suufonrenda (4 consecutive identical wind discards on first turn)
    const g2 = mkGame();
    g2.hands[0] = ['E', '1m', '2m', '3m', '4m', '5m', '6m', '7m', '8m', '9m', '1p', '2p', '3p', '4p'];
    g2.hands[1] = ['E', '1m', '2m', '3m', '4m', '5m', '6m', '7m', '8m', '9m', '1p', '2p', '3p'];
    g2.hands[2] = ['E', '1s', '2s', '3s', '4s', '5s', '6s', '7s', '8s', '9s', '1p', '2p', '3p'];
    g2.hands[3] = ['E', '1s', '2s', '3s', '4s', '5s', '6s', '7s', '8s', '9s', '4p', '5p', '6p'];
    g2.drawnTile[0] = '4p';
    g2.currentActor = 0;
    g2.phase = 'own_turn';
    for (let s = 0; s < 4; s++) {
      expect(g2.currentActor).toBe(s);
      g2.applyOwnAction(s, { kind: 'discard', actionStr: 'E', tile: 'E', tsumogiri: false });
      if (g2.phase === 'reaction') {
        for (const rs of [...g2.pendingReactionSeats]) {
          if (g2.phase !== 'reaction') break;
          g2.submitReaction(rs, { kind: 'pass', actionStr: 'skip' });
        }
      }
    }
    expect(g2.phase).toBe('round_end');
    expect(g2.lastSettlement?.reason).toBe('사풍연타 유국');
    expect(g2.lastSettlement?.oyaRenchan).toBe(true);

    // 3. Suuchariichi (4 players all in riichi without ron)
    const g3 = mkGame();
    g3.riichi = [true, true, true, false];
    g3.hands[3] = ['1m', '2m', '3m', '4p', '5p', '6p', '5s', '6s', '7s', '8s', '9s', 'P', 'P', 'C'];
    g3.hands[0] = ['1m', '2m', '4m', '5m', '7m', '8m', '1p', '3p', '5p', '7p', '9p', '1s', '3s'];
    g3.hands[1] = ['1m', '2m', '4m', '5m', '7m', '8m', '1p', '3p', '5p', '7p', '9p', '1s', '3s'];
    g3.hands[2] = ['1m', '2m', '4m', '5m', '7m', '8m', '1p', '3p', '5p', '7p', '9p', '1s', '3s'];
    g3.drawnTile[3] = 'C';
    g3.currentActor = 3;
    g3.phase = 'own_turn';
    g3.applyOwnAction(3, { kind: 'riichi', actionStr: 'riichi:C', tile: 'C', tsumogiri: true });
    expect(g3.phase).toBe('round_end');
    expect(g3.lastSettlement?.reason).toBe('사가리치 유국');
  });

  it('tracks reviewStartStep on fromReplayPrefix Play-On rounds and excludes synthetic pre-edit decisions from AI grading', () => {
    const prefixEvents = [
      {
        type: 'start_kyoku',
        bakaze: 'E',
        dora_marker: '1p',
        kyoku: 1,
        honba: 0,
        kyotaku: 0,
        oya: 0,
        scores: [25000, 25000, 25000, 25000],
        tehais: [
          ['1m', '2m', '3m', '4m', '5m', '6m', '2p', '3p', '4p', '6s', '7s', '8s', 'E'],
          ['1m', '9m', '1p', '9p', '1s', '9s', 'S', 'W', 'N', 'P', 'F', 'C', '2m'],
          ['2m', '3m', '4m', '5p', '6p', '7p', '2s', '3s', '4s', '5s', '6s', '7s', '8s'],
          ['1p', '2p', '3p', '4p', '5p', '6p', '7p', '8p', '9p', '1s', '2s', '3s', '4s'],
        ],
      },
      { type: 'tsumo', actor: 0, pai: '9s' },
      { type: 'dahai', actor: 0, pai: 'E', tsumogiri: false },
      { type: 'tsumo', actor: 1, pai: '8m' },
      { type: 'dahai', actor: 1, pai: 'S', tsumogiri: false },
      { type: 'tsumo', actor: 2, pai: '7m' },
      { type: 'dahai', actor: 2, pai: '7m', tsumogiri: true },
      { type: 'tsumo', actor: 3, pai: '6m' },
      { type: 'dahai', actor: 3, pai: '6m', tsumogiri: true },
      { type: 'tsumo', actor: 0, pai: '5s' },
    ];
    const seatConfigs = [
      { seat: 0, name: 'Hero', isHuman: true },
      { seat: 1, name: 'AI1', isHuman: false },
      { seat: 2, name: 'AI2', isHuman: false },
      { seat: 3, name: 'AI3', isHuman: false },
    ];

    const g = RiichiLiveGame.fromReplayPrefix({
      mode: '4p',
      matchLength: 'single',
      seatConfigs,
      events: prefixEvents,
      humanSeat: 0,
      reviewStartStep: prefixEvents.length, // 10
    });
    expect(g.initialRoundReviewStartStep).toBe(10);

    // Preserved across checkpoint snapshot round-trip
    const restored = RiichiLiveGame.fromSnapshot(g.toSnapshot(), g.completedRoundsEvents);
    expect(restored.initialRoundReviewStartStep).toBe(10);

    // Play hero's first real Play-On discard at index 10
    restored.applyOwnAction(0, { kind: 'discard', actionStr: 'discard:9s', tile: '9s', tsumogiri: false });
    const parsed = restored.toParsedPaipu(true);
    expect(parsed.rounds[0].review_start_step).toBe(10);

    // Pre-edit decision (step 2, trigger 1) -> excluded
    expect(isDecisionAtOrAfterReviewStart({ step_idx: 2, trigger_event_idx: 1 }, 10)).toBe(false);
    // Opponent's synthetic discard at index 9 (trigger 8) -> excluded
    expect(isDecisionAtOrAfterReviewStart({ step_idx: 9, trigger_event_idx: 8 }, 10)).toBe(false);
    // Hero's Play-On discard at index 10 (trigger 9) -> included (both Miai with trigger_event_idx & Prism without)
    expect(isDecisionAtOrAfterReviewStart({ step_idx: 10, trigger_event_idx: 9 }, 10)).toBe(true);
    expect(isDecisionAtOrAfterReviewStart({ step_idx: 10 }, 10)).toBe(true);
    // Hero's Play-On reaction skip on opponent's discard at index 9 (step 9, trigger 9) -> included
    expect(isDecisionAtOrAfterReviewStart({ step_idx: 9, trigger_event_idx: 9 }, 10)).toBe(true);
  });
});
