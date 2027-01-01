import { afterEach, describe, expect, it, vi } from 'vitest';
import { convertPaipuUrlViaApi, extractPaipuUrl } from '../src/parsers/convertClient.ts';

const SAMPLE_3P_TENHOU = {
  ver: '2.3',
  ref: '261226-acfeed70-c04c-47ff-81c9-57901e40129d',
  ratingc: 'PF3',
  name: ['P1', 'P2', 'P3'],
  rule: { disp: '三王座の間南喰', aka51: 0, aka52: 1, aka53: 1 },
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

describe('paipu-select convert API client', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('extracts Mahjong Soul and Tenhou URLs and bare paipu IDs', () => {
    expect(
      extractPaipuUrl(
        '雀魂牌譜:https://game.mahjongsoul.com/?paipu=261226-acfeed70-c04c-47ff-81c9-57901e40129d_a460096575',
      ),
    ).toBe('https://game.mahjongsoul.com/?paipu=261226-acfeed70-c04c-47ff-81c9-57901e40129d_a460096575');
    expect(extractPaipuUrl('261226-6a47b32a-e857-4e9f-bdb4-7acf16271683')).toBe(
      'https://game.mahjongsoul.com/?paipu=261226-6a47b32a-e857-4e9f-bdb4-7acf16271683',
    );
    expect(extractPaipuUrl('261226-6a47b32a-e857-4e9f-bdb4-7acf16271683_a460096575')).toBe(
      'https://game.mahjongsoul.com/?paipu=261226-6a47b32a-e857-4e9f-bdb4-7acf16271683_a460096575',
    );
    expect(extractPaipuUrl('dbuach902h9dub5gkd6g')).toBe('dbuach902h9dub5gkd6g');
    expect(extractPaipuUrl('dbuach902h9dub5gkd6g@3')).toBe('dbuach902h9dub5gkd6g@3');
    expect(extractPaipuUrl('a1b2c3d4-e5f6-4789-abcd-0123456789ef@2')).toBe(
      'a1b2c3d4-e5f6-4789-abcd-0123456789ef@2',
    );
    expect(extractPaipuUrl('2026010100gm-0009-0000-abcdef12')).toBe(
      'https://tenhou.net/0/?log=2026010100gm-0009-0000-abcdef12',
    );
    expect(extractPaipuUrl('https://tenhou.net/0/?log=2026010100gm-0009-0000-abcdef12')).toBe(
      'https://tenhou.net/0/?log=2026010100gm-0009-0000-abcdef12',
    );
    expect(() => extractPaipuUrl('https://example.com/not-a-paipu')).toThrow();
  });

  it('handles 202 queued job polling and converts returned PF3 Tenhou JSON to 3P MJAI', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ job: 'O0XxXykvc1zH8V0n-5yOibeAkYCpiqbF', position: 1, poll_after: 0.01 }), {
          status: 202,
          headers: {
            'Content-Type': 'application/json',
            'X-Paipu-Visitor': 'visitor-token-1',
          },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(SAMPLE_3P_TENHOU), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

    vi.stubGlobal('fetch', fetchMock);

    const statuses: string[] = [];
    const paipu = await convertPaipuUrlViaApi({
      paipuUrl: 'https://game.mahjongsoul.com/?paipu=261226-acfeed70-c04c-47ff-81c9-57901e40129d_a460096575',
      apiBase: 'https://converter.example.com',
      onStatus: (s) => statuses.push(s.phase),
    });

    expect(paipu.mode).toBe('3p');
    expect(paipu.seats.map((s) => s.nickname)).toEqual(['P1', 'P2', 'P3']);
    expect(statuses).toEqual(['submitting', 'queued', 'parsing']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe('https://converter.example.com/api/convert');
    expect(fetchMock.mock.calls[1][0]).toBe(
      'https://converter.example.com/api/convert/status?job=O0XxXykvc1zH8V0n-5yOibeAkYCpiqbF',
    );
  });

  it('automatically retries transient 540 errors without user intervention', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: '패보 조회 실패 · code 540' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(SAMPLE_3P_TENHOU), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

    vi.stubGlobal('fetch', fetchMock);

    const paipu = await convertPaipuUrlViaApi({
      paipuUrl: 'https://game.mahjongsoul.com/?paipu=261226-acfeed70-c04c-47ff-81c9-57901e40129d_a460096575',
      apiBase: 'https://converter.example.com',
    });

    expect(paipu.mode).toBe('3p');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('converts tenhou.net/6/#json=... and /5/#json=... URLs locally without calling the remote API', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const url6 = `https://tenhou.net/6/#json=${encodeURIComponent(JSON.stringify(SAMPLE_3P_TENHOU))}&tw=1&ts=0`;
    expect(extractPaipuUrl(url6)).toBe(url6);

    const statuses: string[] = [];
    const paipu = await convertPaipuUrlViaApi({
      paipuUrl: url6,
      apiBase: '',
      onStatus: (s) => statuses.push(s.phase),
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(statuses).toEqual(['parsing']);
    expect(paipu.mode).toBe('3p');
    expect(paipu.preferred_seat).toBe(1);
    expect(paipu.seats.map((s) => s.nickname)).toEqual(['P1', 'P2', 'P3']);
    expect(paipu.paipu_url).toBe(
      'https://game.mahjongsoul.com/?paipu=261226-acfeed70-c04c-47ff-81c9-57901e40129d',
    );
  });
});
