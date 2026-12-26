import { describe, expect, it } from 'vitest';
import { convertTenhouJsonToMjai } from '../src/parsers/tenhouToMjai.ts';
import { parseMjaiJsonlText, recommendedMiaiBotForPaipu } from '../src/parsers/mjai.ts';
import {
  adaptRoundEventsForEngine,
  adaptWhatIfPrefix,
  buildRuleNotesFromAdaptation,
} from '../src/engines/holoRules.ts';
import { buildDecisionFromMiaiStep } from '../src/engines/miaiRunner.ts';
import type { MjaiEvent } from '../src/engines/types.ts';
import type { StepAnalysisResult } from '../src/engines/mikiri/worker_protocol.ts';

describe('Hololive Mahjong Tenhou JSON -> MJAI conversion', () => {
  it('reconstructs interleaved pon calls on repeated discards (holo-tracker 96e716d0 regression)', () => {
    const tenhouDoc = {
      name: ['P0', 'P1', 'P2', 'P3'],
      rule: { disp: '四南喰赤', aka51: 1, aka52: 1, aka53: 1 },
      log: [
        [
          [5, 0, 0], // S2 (oya = seat 1)
          [25000, 25000, 25000, 25000],
          [11],
          [],
          // Seat 0
          [12, 13, 14, 21, 22, 23, 31, 32, 33, 41, 42, 43, 44],
          [17],
          [12],
          // Seat 1 (oya)
          [11, 12, 13, 21, 22, 23, 31, 32, 33, 45, 45, 46, 46],
          [19],
          [60],
          // Seat 2 (pons 9s from shimocha=seat 3)
          [14, 15, 16, 24, 25, 26, 34, 35, 36, 39, 39, 41, 42],
          [15, '3939p39'],
          [60, 25],
          // Seat 3 (discards 9s, then pons 2m from seat 0 and discards second 9s)
          [12, 12, 18, 19, 27, 28, 29, 37, 38, 39, 39, 43, 44],
          [32, '1212p12', 16],
          [39, 39, 60],
          ['流局', [0, 0, 0, 0]],
        ],
      ],
    };

    const { events } = convertTenhouJsonToMjai(tenhouDoc);
    const seq = events
      .filter((e) => e.type === 'tsumo' || e.type === 'dahai' || e.type === 'pon')
      .map((e) => [e.type, e.actor, e.target ?? null, e.pai]);

    expect(seq).toEqual([
      ['tsumo', 1, null, '9m'],
      ['dahai', 1, null, '9m'],
      ['tsumo', 2, null, '5m'],
      ['dahai', 2, null, '5m'],
      ['tsumo', 3, null, '2s'],
      ['dahai', 3, null, '9s'],
      ['tsumo', 0, null, '7m'],
      ['dahai', 0, null, '2m'],
      ['pon', 3, 0, '2m'],
      ['dahai', 3, null, '9s'],
      ['pon', 2, 3, '9s'],
      ['dahai', 2, null, '5p'],
      ['tsumo', 3, null, '6m'],
      ['dahai', 3, null, '6m'],
    ]);
  });

  it('handles 3P pon target decoding for both HoloJong and standard Tenhou markers (zero self-target)', () => {
    // Seat 0 calls pon from seat 2 using '-' (mark=0, standard Tenhou 3P kamicha)
    const tenhou3p = {
      ratingc: 'PF3',
      name: ['A', 'B', 'C'],
      rule: { disp: '三東喰赤', aka51: 0, aka52: 1, aka53: 1 },
      log: [
        [
          [0, 0, 0],
          [35000, 35000, 35000],
          [21],
          [],
          // Seat 0: draws 1m, discards 1m; later pons 9s from seat 2 via p393939 (kamicha)
          [11, 19, 21, 22, 23, 24, 25, 26, 31, 32, 39, 39, 41],
          [11, 'p393939'],
          [60, 41],
          // Seat 1
          [11, 19, 21, 22, 23, 24, 25, 26, 31, 32, 33, 42, 43],
          [27],
          [60],
          // Seat 2: discards 9s
          [11, 19, 21, 22, 23, 24, 25, 26, 31, 32, 33, 39, 44],
          [28],
          [39],
          ['流局', [0, 0, 0]],
        ],
      ],
    };

    const { events, pnum, roundType } = convertTenhouJsonToMjai(tenhou3p);
    expect(pnum).toBe(3);
    expect(roundType).toBe(2); // East-only
    const pon = events.find((e) => e.type === 'pon');
    expect(pon).toBeDefined();
    expect(pon?.actor).toBe(0);
    expect(pon?.target).toBe(2);
    expect(pon?.pai).toBe('9s');
  });

  it('emits open-kan dora AFTER dahai (not before dahai) and handles chained open kans', () => {
    // Seat 0 discards 1m, seat 1 calls daiminkan 1m -> rinshan tsumo 3s -> dahai 3s -> dora 2p
    const tenhou = {
      name: ['A', 'B', 'C', 'D'],
      rule: { disp: '四南喰赤', aka51: 1, aka52: 1, aka53: 1 },
      log: [
        [
          [0, 0, 0],
          [25000, 25000, 25000, 25000],
          [21, 22], // initial 1p, kan-dora 2p
          [],
          // Seat 0: discards 1m
          [11, 12, 13, 21, 22, 23, 31, 32, 33, 41, 42, 43, 44],
          [19],
          [11],
          // Seat 1: daiminkan 1m from seat 0 (kamicha -> m11111111), rinshan draw 3s, discard 3s
          [11, 11, 11, 24, 25, 26, 34, 35, 36, 45, 46, 47, 15],
          ['m11111111', 33],
          [0, 60],
          // Seat 2
          [12, 13, 14, 21, 22, 23, 31, 32, 33, 41, 42, 43, 44],
          [],
          [],
          // Seat 3
          [12, 13, 14, 21, 22, 23, 31, 32, 33, 41, 42, 43, 44],
          [],
          [],
          ['流局', [0, 0, 0, 0]],
        ],
      ],
    };

    const { events } = convertTenhouJsonToMjai(tenhou);
    const types = events.map((e) => e.type);
    const kanIdx = types.indexOf('daiminkan');
    const rinshanIdx = types.indexOf('tsumo', kanIdx + 1);
    const dahaiIdx = types.indexOf('dahai', rinshanIdx + 1);
    const doraIdx = types.indexOf('dora');

    expect(kanIdx).toBeGreaterThan(0);
    expect(rinshanIdx).toBeGreaterThan(kanIdx);
    expect(dahaiIdx).toBeGreaterThan(rinshanIdx);
    expect(doraIdx).toBeGreaterThan(dahaiIdx);
    expect(events[doraIdx].dora_marker).toBe('2p');
  });

  it('handles Hololive immediate 4th-kan Suukaikan abort on ankan without rinshan draw', () => {
    const tenhou = {
      ratingc: 'PF3',
      name: ['A', 'B', 'C'],
      rule: { disp: '三東喰赤', aka51: 0, aka52: 1, aka53: 1 },
      log: [
        [
          [1, 0, 0],
          [50000, 25200, 29800],
          [21],
          [],
          // Seat 0: draws 9p and declares 4th ankan -> immediate 四槓散了!
          [11, 19, 29, 29, 29, 22, 23, 24, 31, 32, 33, 41, 42],
          [29],
          ['292929a29'],
          // Seat 1 (oya): draws 4p, discards 4p
          [31, 31, 31, 38, 38, 38, 24, 25, 26, 27, 43, 45, 45],
          [24],
          [60],
          // Seat 2: draws 5s, discards 5s
          [46, 46, 46, 22, 23, 24, 35, 36, 37, 28, 28, 47, 47],
          [35],
          [60],
          ['四槓散了'],
        ],
      ],
    };

    const { events } = convertTenhouJsonToMjai(tenhou);
    const ankanIdx = events.findIndex((e) => e.type === 'ankan');
    const ryuIdx = events.findIndex((e) => e.type === 'ryukyoku');
    expect(ankanIdx).toBeGreaterThan(0);
    expect(ryuIdx).toBe(ankanIdx + 1);
    expect(events[ryuIdx].reason).toBe('sukaikan');
  });

  it('normalizes Nagashi Mangan encoded as 和了 with 流し満貫 yaku into nagashimangan ryukyoku', () => {
    const tenhou = {
      name: ['A', 'B', 'C', 'D'],
      rule: { disp: '四南喰赤', aka51: 1, aka52: 1, aka53: 1 },
      log: [
        [
          [0, 0, 0],
          [25000, 25000, 25000, 25000],
          [21],
          [],
          [11, 19, 21, 29, 31, 39, 41, 42, 43, 44, 45, 46, 47],
          [11],
          [60],
          [12, 13, 14, 22, 23, 24, 32, 33, 34, 25, 26, 27, 28],
          [],
          [],
          [12, 13, 14, 22, 23, 24, 32, 33, 34, 25, 26, 27, 28],
          [],
          [],
          [12, 13, 14, 22, 23, 24, 32, 33, 34, 25, 26, 27, 28],
          [],
          [],
          ['和了', [12000, -4000, -4000, -4000], [0, 0, 0, '満貫4000点∀', '流し満貫']],
        ],
      ],
    };

    const { events } = convertTenhouJsonToMjai(tenhou);
    expect(events.some((e) => e.type === 'hora')).toBe(false);
    const ryu = events.find((e) => e.type === 'ryukyoku');
    expect(ryu?.reason).toBe('nagashimangan');
    expect(ryu?.deltas).toEqual([12000, -4000, -4000, -4000]);
  });

  it('recognizes Majsoul Heavenly Realm (天上の殿 / 천외천) as throne-tier for Miai B recommendation', () => {
    const parsed = parseMjaiJsonlText(
      JSON.stringify({
        name: ['A', 'B', 'C', 'D'],
        rule: { disp: '天上の殿南喰赤', aka51: 1, aka52: 1, aka53: 1 },
        log: [
          [
            [0, 0, 0],
            [25000, 25000, 25000, 25000],
            [21],
            [],
            [11, 12, 13, 21, 22, 23, 31, 32, 33, 41, 42, 43, 44],
            [19],
            [60],
            [11, 12, 13, 21, 22, 23, 31, 32, 33, 41, 42, 43, 44],
            [],
            [],
            [11, 12, 13, 21, 22, 23, 31, 32, 33, 41, 42, 43, 44],
            [],
            [],
            [11, 12, 13, 21, 22, 23, 31, 32, 33, 41, 42, 43, 44],
            [],
            [],
            ['流局', [0, 0, 0, 0]],
          ],
        ],
      }),
      'majsoul.json',
    );
    expect(parsed.rule_disp).toBe('天上の殿南喰赤');
    expect(recommendedMiaiBotForPaipu(parsed, 0)).toBe('B');
  });
});

describe('Hololive Mahjong Rule Adapter (adaptRoundEventsForEngine)', () => {
  it('reorders immediate open-kan dora to standard post-discard MJAI order and preserves raw index mapping', () => {
    const raw: MjaiEvent[] = [
      {
        type: 'start_kyoku',
        bakaze: 'E',
        kyoku: 1,
        honba: 0,
        kyotaku: 0,
        oya: 0,
        scores: [25000, 25000, 25000, 25000],
        dora_marker: '1p',
        tehais: [
          ['1m', '1m', '1m', '2p', '3p', '4p', '5p', '6p', '7s', '8s', '9s', 'E', 'E'],
          ['1s', '2s', '3s', '4s', '5s', '6s', '7p', '8p', '9p', '2m', '3m', '4m', '1m'],
          ['1m', '2m', '3m', '4m', '5m', '6m', '7m', '8m', '9m', '1p', '2p', '3p', '4p'],
          ['1s', '2s', '3s', '4s', '5s', '6s', '7s', '8s', '9s', 'P', 'F', 'C', 'N'],
        ],
      },
      { type: 'tsumo', actor: 0, pai: '5s' },
      { type: 'dahai', actor: 0, pai: '5s', tsumogiri: true },
      { type: 'tsumo', actor: 1, pai: '7m' },
      { type: 'dahai', actor: 1, pai: '1m', tsumogiri: false },
      { type: 'daiminkan', actor: 0, target: 1, pai: '1m', consumed: ['1m', '1m', '1m'] },
      { type: 'dora', dora_marker: '2p' }, // immediate kan-dora (rawIdx = 6)
      { type: 'tsumo', actor: 0, pai: '3s' }, // rawIdx = 7
      { type: 'dahai', actor: 0, pai: '3s', tsumogiri: true }, // rawIdx = 8
      { type: 'ryukyoku', reason: 'fanpai', deltas: [0, 0, 0, 0] },
      { type: 'end_kyoku' },
    ];

    const res = adaptRoundEventsForEngine(raw, 4);
    expect(res.flags.kanDoraReordered).toBe(true);
    const types = res.events.map((e) => e.type);
    const kanIdx = types.indexOf('daiminkan');
    const tsumoIdx = types.indexOf('tsumo', kanIdx + 1);
    const dahaiIdx = types.indexOf('dahai', tsumoIdx + 1);
    const doraIdx = types.indexOf('dora');

    expect(tsumoIdx).toBe(kanIdx + 1);
    expect(dahaiIdx).toBe(tsumoIdx + 1);
    expect(doraIdx).toBe(dahaiIdx + 1);
    expect(res.adaptedToRawIdx[tsumoIdx]).toBe(7);
    expect(res.adaptedToRawIdx[dahaiIdx]).toBe(8);
    expect(res.adaptedToRawIdx[doraIdx]).toBe(6);
    const edited = adaptWhatIfPrefix(raw, 4, 8);
    expect(edited.stepIdx).toBe(7);
    expect(edited.events[edited.stepIdx - 1].type).toBe('tsumo');
    expect(() => adaptWhatIfPrefix(raw, 4, 7)).toThrow();
    expect(() => adaptWhatIfPrefix(raw, 4, 0)).toThrow();
    expect(() => adaptWhatIfPrefix(raw, 4, raw.length + 1)).toThrow();
  });

  it('normalizes Nagashi Mangan emitted as hora into ryukyoku(nagashimangan)', () => {
    const raw: MjaiEvent[] = [
      {
        type: 'start_kyoku',
        bakaze: 'E',
        kyoku: 1,
        honba: 0,
        kyotaku: 0,
        oya: 0,
        scores: [25000, 25000, 25000, 25000],
        dora_marker: '1p',
        tehais: Array.from({ length: 4 }, () => Array(13).fill('1m')),
      },
      { type: 'tsumo', actor: 0, pai: '1s' },
      { type: 'dahai', actor: 0, pai: '1s', tsumogiri: true },
      // Hololive-style Nagashi Mangan emitted as self-hora right after dahai (no tsumo for actor=2!)
      { type: 'hora', actor: 2, target: 2, deltas: [-4000, -2000, 8000, -2000] },
      { type: 'end_kyoku' },
    ];

    const res = adaptRoundEventsForEngine(raw, 4);
    expect(res.flags.nagashiAsHoraNormalized).toBe(true);
    expect(res.flags.nagashiMangan).toBe(true);
    expect(res.events.some((e) => e.type === 'hora')).toBe(false);
    const ryu = res.events.find((e) => e.type === 'ryukyoku');
    expect(ryu?.reason).toBe('nagashimangan');
    expect(ryu?.deltas).toEqual([-4000, -2000, 8000, -2000]);
  });

  it('demotes excess red fives consistently and shifts negative / <1000 riichi scores uniformly', () => {
    const raw: MjaiEvent[] = [
      {
        type: 'start_kyoku',
        bakaze: 'E',
        kyoku: 1,
        honba: 0,
        kyotaku: 0,
        oya: 0,
        scores: [500, -1500, 50500, 50500],
        dora_marker: '1p',
        tehais: [
          ['1m', '2m', '3m', '4p', '5pr', '5pr', '6p', '7s', '8s', '9s', '2s', '3s', 'E'],
          ['1m', '2m', '3m', '4p', '5p', '6p', '7s', '8s', '9s', 'P', 'P', 'F', 'F'],
          ['1m', '2m', '3m', '4p', '5p', '6p', '7s', '8s', '9s', 'C', 'C', 'N', 'N'],
          ['1m', '2m', '3m', '4p', '5p', '6p', '7s', '8s', '9s', 'S', 'S', 'W', 'W'],
        ],
      },
      { type: 'tsumo', actor: 0, pai: 'E' },
      { type: 'reach', actor: 0 },
      { type: 'dahai', actor: 0, pai: '5pr', tsumogiri: false },
      { type: 'reach_accepted', actor: 0 },
      { type: 'tsumo', actor: 1, pai: '1p' },
      { type: 'dahai', actor: 1, pai: '1p', tsumogiri: true },
      { type: 'tsumo', actor: 0, pai: '4s' },
      { type: 'dahai', actor: 0, pai: '5pr', tsumogiri: false },
      { type: 'end_kyoku' },
    ];

    const res = adaptRoundEventsForEngine(raw, 4);
    expect(res.flags.excessRed).toBe(true);
    expect(res.flags.belowZero).toBe(true);
    expect(res.flags.riichiUnder1000).toBe(true);
    expect(res.flags.scoreShifted).toBe(true);
    expect(res.flags.scoreShiftAmount).toBe(2000);

    // Uniform score shift preserves exact point gaps
    const scores = res.events[0].scores!;
    expect(scores).toEqual([2500, 500, 52500, 52500]);
    expect(scores[0] - scores[1]).toBe(500 - -1500);

    // Excess 5pr demoted consistently across initial hand and second discard
    const h0 = res.events[0].tehais![0];
    expect(h0.filter((t) => t === '5pr')).toHaveLength(1);
    expect(h0.filter((t) => t === '5p')).toHaveLength(1);
    const dahais = res.events.filter((e) => e.type === 'dahai' && e.actor === 0);
    expect(dahais[0].pai).toBe('5pr');
    expect(dahais[1].pai).toBe('5p');

    const notes = buildRuleNotesFromAdaptation({
      engine: 'miai',
      akaFlag: false,
      roundFlags: [res.flags],
      outsideRulesCount: 2,
    });
    const codes = notes.map((n) => n.code);
    expect(codes).toContain('no_red_fives');
    expect(codes).toContain('excess_red_fives');
    expect(codes).toContain('below_zero');
    expect(codes).toContain('riichi_under_1000');
    expect(codes).toContain('moves_skipped');
  });

  it('detects immediate 4-kan Suukaikan abort and leaves standard Tenhou rounds completely untouched', () => {
    const suukaikanRound: MjaiEvent[] = [
      {
        type: 'start_kyoku',
        bakaze: 'E',
        kyoku: 1,
        honba: 0,
        kyotaku: 0,
        oya: 0,
        scores: [25000, 25000, 25000, 25000],
        dora_marker: '1p',
        tehais: Array.from({ length: 4 }, () => Array(13).fill('1m')),
      },
      { type: 'ankan', actor: 0, consumed: ['1m', '1m', '1m', '1m'] },
      { type: 'dora', dora_marker: '2p' },
      { type: 'ankan', actor: 1, consumed: ['2m', '2m', '2m', '2m'] },
      { type: 'dora', dora_marker: '3p' },
      { type: 'ankan', actor: 0, consumed: ['3m', '3m', '3m', '3m'] },
      { type: 'dora', dora_marker: '4p' },
      { type: 'ankan', actor: 1, consumed: ['4m', '4m', '4m', '4m'] },
      { type: 'ryukyoku', reason: 'sukaikan', deltas: [0, 0, 0, 0] },
      { type: 'end_kyoku' },
    ];
    const res = adaptRoundEventsForEngine(suukaikanRound, 4);
    expect(res.flags.suukaikanImmediate).toBe(true);

    const stdRound: MjaiEvent[] = [
      {
        type: 'start_kyoku',
        bakaze: 'E',
        kyoku: 1,
        honba: 0,
        kyotaku: 0,
        oya: 0,
        scores: [25000, 25000, 25000, 25000],
        dora_marker: '1p',
        tehais: [
          ['1m', '2m', '3m', '4p', '5pr', '6p', '7s', '8s', '9s', 'E', 'E', 'P', 'C'],
          ['1m', '2m', '3m', '4p', '5p', '6p', '7s', '8s', '9s', 'P', 'P', 'F', 'F'],
          ['1m', '2m', '3m', '4p', '5p', '6p', '7s', '8s', '9s', 'C', 'C', 'N', 'N'],
          ['1m', '2m', '3m', '4p', '5p', '6p', '7s', '8s', '9s', 'S', 'S', 'W', 'W'],
        ],
      },
      { type: 'tsumo', actor: 0, pai: '5sr' },
      { type: 'dahai', actor: 0, pai: 'P', tsumogiri: false },
      { type: 'end_kyoku' },
    ];
    const stdRes = adaptRoundEventsForEngine(stdRound, 4);
    expect(stdRes.events).toEqual(stdRound);
    expect(stdRes.adaptedToRawIdx).toEqual([0, 1, 2, 3]);
    expect(buildRuleNotesFromAdaptation({ engine: 'miai', roundFlags: [stdRes.flags] })).toEqual([]);
  });
});

describe('Miai decision builder Hololive edge cases', () => {
  it('recognizes seat 2 and seat 3 ron on Triple Ron (not falsely marked as skip/override)', () => {
    const events: MjaiEvent[] = [
      {
        type: 'start_kyoku',
        bakaze: 'E',
        kyoku: 1,
        honba: 0,
        kyotaku: 0,
        oya: 0,
        scores: [25000, 25000, 25000, 25000],
        dora_marker: '1p',
        tehais: Array.from({ length: 4 }, () => Array(13).fill('1m')),
      },
      { type: 'dahai', actor: 0, pai: '5s', tsumogiri: false },
      { type: 'hora', actor: 1, target: 0, deltas: [-8000, 8000, 0, 0] },
      { type: 'hora', actor: 2, target: 0, deltas: [-8000, 0, 8000, 0] },
      { type: 'hora', actor: 3, target: 0, deltas: [-8000, 0, 0, 8000] },
      { type: 'end_kyoku' },
    ];

    const stepRes: StepAnalysisResult = {
      acted: true,
      top_k: [
        { action_id: 0, prob: 0.99, logit: 5.0, label: 'ron', mjai: { type: 'hora', actor: 2, target: 0 } },
        { action_id: 1, prob: 0.01, logit: 0.0, label: 'pass', mjai: { type: 'none' } },
      ],
    };

    const dummySnaps = events.map(() => ({
      hands: Array.from({ length: 4 }, () => ['1m']),
      drawn: [null, null, null, null],
      melds: [[], [], [], []],
      riichi: [false, false, false, false],
      scores: [25000, 25000, 25000, 25000],
      dora: ['1p'],
      turns: [1, 1, 1, 1],
      remaining: 60,
    }));

    const dec2 = buildDecisionFromMiaiStep({
      stepRes,
      rawEvents: events,
      adaptedEvents: events,
      evIdx: 1,
      seat: 2,
      players: 4,
      mode: '4p',
      bot: 'B',
      oya: 0,
      isAllLast: false,
      snaps: dummySnaps,
    });
    expect(dec2).not.toBeNull();
    expect(dec2?.actual).toBe('ron');
    expect(dec2?.actual_rank).toBe(1);
    expect(dec2?.step_idx).toBe(3);

    const dec3 = buildDecisionFromMiaiStep({
      stepRes: {
        ...stepRes,
        top_k: [
          { action_id: 0, prob: 0.99, logit: 5.0, label: 'ron', mjai: { type: 'hora', actor: 3, target: 0 } },
          { action_id: 1, prob: 0.01, logit: 0.0, label: 'pass', mjai: { type: 'none' } },
        ],
      },
      rawEvents: events,
      adaptedEvents: events,
      evIdx: 1,
      seat: 3,
      players: 4,
      mode: '4p',
      bot: 'B',
      oya: 0,
      isAllLast: false,
      snaps: dummySnaps,
    });
    expect(dec3).not.toBeNull();
    expect(dec3?.actual).toBe('ron');
    expect(dec3?.actual_rank).toBe(1);
    expect(dec3?.step_idx).toBe(4);
  });

  it('skips outside-rules custom moves instead of falsely grading them as prob=0 blunders', () => {
    const events: MjaiEvent[] = [
      {
        type: 'start_kyoku',
        bakaze: 'E',
        kyoku: 1,
        honba: 0,
        kyotaku: 0,
        oya: 0,
        scores: [25000, 25000, 25000, 25000],
        dora_marker: '1p',
        tehais: Array.from({ length: 4 }, () => Array(13).fill('1m')),
      },
      { type: 'tsumo', actor: 0, pai: 'P' },
      { type: 'reach', actor: 0 },
      { type: 'dahai', actor: 0, pai: 'P', tsumogiri: true },
      { type: 'end_kyoku' },
    ];

    // Miai didn't include riichi:P (e.g. live wall < 4 custom rule)
    const stepRes: StepAnalysisResult = {
      acted: true,
      top_k: [
        { action_id: 0, prob: 0.8, logit: 2.0, label: 'dahai P (tsumogiri)', mjai: { type: 'dahai', actor: 0, pai: 'P', tsumogiri: true } },
        { action_id: 1, prob: 0.2, logit: 0.6, label: 'dahai 1m (tedashi)', mjai: { type: 'dahai', actor: 0, pai: '1m', tsumogiri: false } },
      ],
    };

    const dummySnaps = events.map(() => ({
      hands: Array.from({ length: 4 }, () => ['1m', 'P']),
      drawn: ['P', null, null, null],
      melds: [[], [], [], []],
      riichi: [false, false, false, false],
      scores: [25000, 25000, 25000, 25000],
      dora: ['1p'],
      turns: [17, 17, 17, 17],
      remaining: 2,
    }));

    let skipped = 0;
    const dec = buildDecisionFromMiaiStep({
      stepRes,
      rawEvents: events,
      adaptedEvents: events,
      evIdx: 1,
      seat: 0,
      players: 4,
      mode: '4p',
      bot: 'B',
      oya: 0,
      isAllLast: false,
      snaps: dummySnaps,
      onOutsideRules: () => {
        skipped++;
      },
    });
    expect(dec).toBeNull();
    expect(skipped).toBe(1);
  });
});
