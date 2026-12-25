import { describe, expect, it } from 'vitest';
import { parseMjaiJsonlText } from '../src/parsers/mjai.ts';

describe('MJAI JSONL & Tenhou JSON parsers', () => {
  it('parses 4P PAIPU_Epsilon.jsonl format with seats and rounds', () => {
    const jsonl = [
      JSON.stringify({ type: 'start_game', names: ['Alice', 'Bob', 'Carol', 'Dave'] }),
      JSON.stringify({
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
      }),
      JSON.stringify({ type: 'tsumo', actor: 0, pai: '5m' }),
      JSON.stringify({ type: 'dahai', actor: 0, pai: 'C', tsumogiri: false }),
      JSON.stringify({ type: 'end_kyoku' }),
      JSON.stringify({ type: 'end_game' }),
    ].join('\n');

    const paipu = parseMjaiJsonlText(jsonl, 'PAIPU_Epsilon.jsonl');
    expect(paipu.mode).toBe('4p');
    expect(paipu.seats.map((s) => s.nickname)).toEqual(['Alice', 'Bob', 'Carol', 'Dave']);
    expect(paipu.rounds).toHaveLength(1);
    expect(paipu.rounds[0].round_no).toBe(0);
    expect(paipu.rounds[0].events[0].type).toBe('start_kyoku');
    expect(paipu.rounds[0].events.at(-1)?.type).toBe('end_kyoku');
  });

  it('parses 3P PAIPU_Epsilon_3P.jsonl format with 3 seats and normalizes nukidora to kita', () => {
    const jsonl = [
      JSON.stringify({ type: 'start_game', names: ['P1', 'P2', 'P3'] }),
      JSON.stringify({
        type: 'start_kyoku',
        bakaze: 'E',
        dora_marker: '1m',
        kyoku: 1,
        honba: 1,
        kyotaku: 1,
        oya: 0,
        scores: [35000, 35000, 35000],
        tehais: [
          ['1m', '9m', '1p', '2p', '3p', '5pr', '6p', '7p', '2s', '3s', '4s', 'N', 'P'],
          ['1p', '2p', '3p', '4p', '5p', '6p', '7p', '8p', '9p', '1s', '2s', '3s', 'E'],
          ['1s', '2s', '3s', '4s', '5sr', '6s', '7s', '8s', '9s', 'S', 'W', 'F', 'C'],
        ],
      }),
      JSON.stringify({ type: 'tsumo', actor: 0, pai: '9s' }),
      JSON.stringify({ type: 'nukidora', actor: 0, pai: 'N' }),
      JSON.stringify({ type: 'tsumo', actor: 0, pai: '5s' }),
      JSON.stringify({ type: 'dahai', actor: 0, pai: '1m', tsumogiri: false }),
      JSON.stringify({ type: 'end_kyoku' }),
    ].join('\n');

    const paipu = parseMjaiJsonlText(jsonl, 'PAIPU_Epsilon_3P.jsonl');
    expect(paipu.mode).toBe('3p');
    expect(paipu.seats).toHaveLength(3);
    expect(paipu.rounds[0].honba).toBe(1);
    expect(paipu.rounds[0].kyotaku).toBe(1);
    expect(paipu.rounds[0].events.some((e) => e.type === 'kita' && e.pai === 'N')).toBe(true);
  });

  it('converts 4P Tenhou JSON to MJAI rounds', () => {
    const tenhou = {
      title: ['四麻 半荘戦', ''],
      name: ['東家', '南家', '西家', '北家'],
      rule: { disp: '四般南喰赤', aka: 1 },
      log: [
        [
          [0, 0, 0],
          [25000, 25000, 25000, 25000],
          [23],
          [],
          [11, 12, 13, 24, 52, 26, 37, 38, 39, 41, 41, 45, 47],
          [15],
          [47],
          [11, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 23, 42],
          [],
          [],
          [21, 22, 23, 24, 25, 26, 27, 28, 29, 31, 32, 33, 43],
          [],
          [],
          [31, 32, 33, 34, 53, 36, 37, 38, 39, 44, 45, 46, 47],
          [],
          [],
          ['流局', [0, 0, 0, 0]],
        ],
      ],
    };

    const paipu = parseMjaiJsonlText(JSON.stringify(tenhou), 'PAIPU_yonma.json');
    expect(paipu.mode).toBe('4p');
    expect(paipu.round_type).toBe(3);
    expect(paipu.rounds).toHaveLength(1);
    const evs = paipu.rounds[0].events;
    expect(evs[0].type).toBe('start_kyoku');
    expect((evs[0].tehais as string[][])[0]).toContain('5pr');
    expect(evs.some((e) => e.type === 'tsumo' && e.pai === '5m')).toBe(true);
    expect(evs.some((e) => e.type === 'dahai' && e.pai === 'C')).toBe(true);
  });

  it('converts 3P Tenhou JSON to 3-player MJAI rounds', () => {
    const tenhou3p = {
      title: ['三麻 南喰赤', ''],
      name: ['A', 'B', 'C'],
      rule: { disp: '三般南喰赤', aka: 1 },
      log: [
        [
          [0, 0, 0],
          [35000, 35000, 35000],
          [11],
          [],
          [11, 19, 21, 22, 23, 52, 26, 27, 32, 33, 34, 45, 47],
          [39],
          [11],
          [21, 22, 23, 24, 25, 26, 27, 28, 29, 31, 32, 33, 41],
          [],
          [],
          [31, 32, 33, 34, 53, 36, 37, 38, 39, 42, 43, 46, 47],
          [],
          [],
          ['流局', [0, 0, 0]],
        ],
      ],
    };

    const paipu = parseMjaiJsonlText(JSON.stringify(tenhou3p), 'PAIPU_sanma.json');
    expect(paipu.mode).toBe('3p');
    expect(paipu.seats).toHaveLength(3);
    expect(paipu.rounds).toHaveLength(1);
    expect((paipu.rounds[0].events[0].tehais as string[][])).toHaveLength(3);
  });
});
