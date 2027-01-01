import { describe, expect, it } from 'vitest';
import {
  extractTenhouInlineJson,
  parseMjaiJsonlText,
  recommendedMiaiBotForPaipu,
  type ParsedPaipu,
} from '../src/parsers/mjai.ts';
import { unwrapTenhouUrlInput } from '../src/editor/scenarioTenhouExport.ts';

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

  it('recommends Miai C for 4P Tenhou & Majsoul Saint-or-below, and Miai B for Riichi City, Holo & Celestial', () => {
    const base: ParsedPaipu = {
      paipu_id: 'local-4p-test',
      source_name: 'test.json',
      mode: '4p',
      round_type: 3,
      seats: [
        { seat_id: 0, tenhou_seat: 0, orig_seat: 0, user_id: 's0', nickname: 'P1' },
        { seat_id: 1, tenhou_seat: 1, orig_seat: 1, user_id: 's1', nickname: 'P2' },
        { seat_id: 2, tenhou_seat: 2, orig_seat: 2, user_id: 's2', nickname: 'P3' },
        { seat_id: 3, tenhou_seat: 3, orig_seat: 3, user_id: 's3', nickname: 'P4' },
      ],
      events: [],
      rounds: [],
    };

    // Tenhou 4P -> Miai C (Avoid 4th)
    expect(
      recommendedMiaiBotForPaipu(
        { ...base, paipu_url: 'https://tenhou.net/0/?log=2026122601gm-00a9-0000-1234abcd' },
        0,
      ),
    ).toBe('C');

    // Riichi City 4P -> Miai B (Balanced), even if seat dan has a rank label
    expect(
      recommendedMiaiBotForPaipu(
        {
          ...base,
          source_name: 'dbuach902h9dub5gkd6g.json',
          paipu_url: 'dbuach902h9dub5gkd6g@0',
          seats: base.seats.map((s) => ({ ...s, dan: '四段' })),
        },
        0,
      ),
    ).toBe('B');

    // Holo Mahjong 4P -> Miai B (Balanced)
    expect(
      recommendedMiaiBotForPaipu(
        {
          ...base,
          paipu_url: 'https://holo-jong.com/?id=11111111-2222-3333-4444-555555555555',
        },
        0,
      ),
    ).toBe('B');
    expect(
      recommendedMiaiBotForPaipu(
        {
          ...base,
          source_name: '11111111-2222-3333-4444-555555555555.json',
          paipu_url: '11111111-2222-3333-4444-555555555555@0',
        },
        0,
      ),
    ).toBe('B');

    // Majsoul 4P Saint -> Miai C, Celestial -> Miai B
    expect(
      recommendedMiaiBotForPaipu(
        {
          ...base,
          paipu_url: 'https://game.mahjongsoul.com/?paipu=261226-11111111-2222-3333-4444-555555555555',
          seats: base.seats.map((s) => ({ ...s, dan: '雀聖★1' })),
        },
        0,
      ),
    ).toBe('C');
    expect(
      recommendedMiaiBotForPaipu(
        {
          ...base,
          paipu_url: 'https://game.mahjongsoul.com/?paipu=261226-11111111-2222-3333-4444-555555555555',
          seats: base.seats.map((s) => ({ ...s, dan: '魂天Lv1' })),
        },
        0,
      ),
    ).toBe('B');

    // 3P defaults: Tenhou 3P -> B (홀로쟝 외 3마 전부 B), Holo 3P Platinum/Radiance -> A, Holo 3P Gold -> B
    expect(
      recommendedMiaiBotForPaipu(
        { ...base, mode: '3p', paipu_url: 'https://tenhou.net/0/?log=2026122601gm-00b9-0000-1234abcd' },
        0,
      ),
    ).toBe('B');
    expect(
      recommendedMiaiBotForPaipu(
        {
          ...base,
          mode: '3p',
          paipu_url: 'https://game.mahjongsoul.com/?paipu=261226-11111111-2222-3333-4444-555555555555',
          rule_disp: '玉の間南喰赤',
        },
        0,
      ),
    ).toBe('B');
    expect(
      recommendedMiaiBotForPaipu(
        {
          ...base,
          mode: '3p',
          paipu_url: '11111111-2222-3333-4444-555555555555',
          title_disp: '홀로마작 래디언스',
        },
        0,
      ),
    ).toBe('A');
    expect(
      recommendedMiaiBotForPaipu(
        {
          ...base,
          mode: '3p',
          paipu_url: '11111111-2222-3333-4444-555555555555',
          title_disp: '홀로마작 골드',
        },
        0,
      ),
    ).toBe('B');
  });

  it('parses tenhou.net/6/#json=... and tenhou.net/5/#json=... URLs in paste text (encoded & raw)', () => {
    const tenhou = {
      title: ['玉の間南喰', '2027-01-01 02:00'],
      name: ['東家', '南家', '西家', '北家'],
      rule: { disp: '玉の間南喰赤', aka: 1 },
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
    const rawJson = JSON.stringify(tenhou);
    const url6 = `https://tenhou.net/6/#json=${encodeURIComponent(rawJson)}&tw=2&ts=0`;
    const url5Raw = `https://tenhou.net/5/#json=${rawJson}&tw=1`;

    const parsed6 = parseMjaiJsonlText(url6, 'pasted_paipu.jsonl');
    expect(parsed6.mode).toBe('4p');
    expect(parsed6.preferred_seat).toBe(2);
    expect(parsed6.title_disp).toBe('玉の間南喰 2027-01-01 02:00');
    expect(parsed6.raw_json).toBe(rawJson);
    expect(parsed6.paipu_url).toBeUndefined();

    const parsed5 = parseMjaiJsonlText(url5Raw, 'pasted_paipu.jsonl');
    expect(parsed5.mode).toBe('4p');
    expect(parsed5.preferred_seat).toBe(1);
    expect(parsed5.seats.map((s) => s.nickname)).toEqual(['東家', '南家', '西家', '北家']);
    expect(parsed5.raw_json).toBe(rawJson);

    expect(unwrapTenhouUrlInput(url5Raw)).toBe(rawJson);
    expect(unwrapTenhouUrlInput(url6)).toBe(rawJson);
    expect(extractTenhouInlineJson('https://tenhou.net/6/#json=%7B%22title%22')).toBeNull();
    expect(() => parseMjaiJsonlText('https://tenhou.net/6/#json=%7B%22title%22')).toThrow(
      /천봉 JSON 주소/,
    );
  });
});
