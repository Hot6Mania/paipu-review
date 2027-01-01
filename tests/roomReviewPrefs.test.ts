import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  countCustomRoomReviewPrefs,
  detectPaipuPlatformAndRoom,
  getInheritedBotForRoom,
  getRoomReviewPrefs,
  resetRoomReviewPrefs,
  resolveCustomMiaiBotForPaipu,
  REVIEW_PLATFORM_GROUPS,
  sanitizeRoomReviewPrefs,
  setPlatformMiaiDefault,
  setPlatformPrismDefault,
  setRoomMiaiDefault,
  setRoomPrismDefault,
} from '../src/storage/roomReviewPrefs.ts';
import {
  recommendedMiaiBotForPaipu,
  recommendedPrismV4StyleForPaipu,
  type ParsedPaipu,
} from '../src/parsers/mjai.ts';

function makeStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

function makePaipu(overrides: Partial<ParsedPaipu> = {}): ParsedPaipu {
  return {
    paipu_id: 'test-id',
    source_name: 'test.json',
    mode: '4p',
    round_type: 3,
    seats: [
      { seat_id: 0, nickname: 'A' },
      { seat_id: 1, nickname: 'B' },
      { seat_id: 2, nickname: 'C' },
      { seat_id: 3, nickname: 'D' },
    ],
    events: [],
    rounds: [],
    ...overrides,
  };
}

beforeEach(() => {
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('localStorage', makeStorage());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('roomReviewPrefs: platform & room detection and overrides', () => {
  it('defines all 4 platforms and all 19 requested rooms', () => {
    const byPlatform = Object.fromEntries(
      REVIEW_PLATFORM_GROUPS.map((g) => [g.platform, g.rooms.map((r) => r.label)]),
    );
    expect(byPlatform.majsoul).toEqual(['동탁', '은탁', '금탁', '옥탁', '왕좌탁', '천외천']);
    expect(byPlatform.tenhou).toEqual(['일반탁', '상탁', '특상탁', '봉황탁']);
    expect(byPlatform.riichicity).toEqual(['신성', '하월', '염양', '은하']);
    expect(byPlatform.holojong).toEqual(['브론즈', '실버', '골드', '플래티넘', '래디언스']);
  });

  it('detects all Majsoul rooms including Heavenly Realm (천외천)', () => {
    const cases: Array<[string, string]> = [
      ['銅の間南喰赤', 'majsoul:bronze'],
      ['銀の間南喰赤', 'majsoul:silver'],
      ['金の間南喰赤', 'majsoul:gold'],
      ['玉の間南喰赤', 'majsoul:jade'],
      ['王座の間南喰赤', 'majsoul:throne'],
      ['天上の殿南喰赤', 'majsoul:heavenly'],
      ['Heavenly Realm South', 'majsoul:heavenly'],
    ];
    for (const [disp, expectedKey] of cases) {
      const det = detectPaipuPlatformAndRoom(
        makePaipu({
          paipu_url: 'https://game.mahjongsoul.com/?paipu=261226-c97c1710-251e-4a99-804d-cf7b14f82014',
          rule_disp: disp,
        }),
      );
      expect(det.platform).toBe('majsoul');
      expect(det.roomKey).toBe(expectedKey);
    }
  });

  it('detects all Tenhou rooms via rule_disp and gm-XXXX bitmask', () => {
    expect(
      detectPaipuPlatformAndRoom(
        makePaipu({ paipu_url: 'https://tenhou.net/0/?log=2026102720gm-0009-0000-6b0c0ca2', rule_disp: '四般南喰赤' }),
      ).roomKey,
    ).toBe('tenhou:ippan');
    expect(
      detectPaipuPlatformAndRoom(
        makePaipu({ paipu_url: 'https://tenhou.net/0/?log=2026102720gm-0029-0000-6b0c0ca2' }),
      ).roomKey,
    ).toBe('tenhou:joukyuu');
    expect(
      detectPaipuPlatformAndRoom(
        makePaipu({ paipu_url: 'https://tenhou.net/0/?log=2026102720gm-0089-0000-6b0c0ca2' }),
      ).roomKey,
    ).toBe('tenhou:tokujou');
    expect(
      detectPaipuPlatformAndRoom(
        makePaipu({ paipu_url: 'https://tenhou.net/0/?log=2026102720gm-00a9-0000-6b0c0ca2' }),
      ).roomKey,
    ).toBe('tenhou:houou');
  });

  it('detects all Riichi City and Holo Mahjong rooms from title/rule metadata', () => {
    const rcCases: Array<[string, string]> = [
      ['段位戦 新星', 'riichicity:nova'],
      ['霞月 半荘', 'riichicity:moon'],
      ['炎陽 半荘', 'riichicity:sun'],
      ['銀河 Galaxy', 'riichicity:galaxy'],
    ];
    for (const [title, expectedKey] of rcCases) {
      const det = detectPaipuPlatformAndRoom(
        makePaipu({ paipu_url: 'dbuach902h9dub5gkd6g', title_disp: title }),
      );
      expect(det.platform).toBe('riichicity');
      expect(det.roomKey).toBe(expectedKey);
    }

    const holoCases: Array<[string, string]> = [
      ['ホロじゃん ブロンズ', 'holojong:bronze'],
      ['ホロじゃん シルバー', 'holojong:silver'],
      ['ホロじゃん ゴールド', 'holojong:gold'],
      ['ホロじゃん プラチナ', 'holojong:platinum'],
      ['ホロじゃん ラディアンス', 'holojong:radiance'],
      ['홀로마작 래디언스', 'holojong:radiance'],
    ];
    for (const [title, expectedKey] of holoCases) {
      const det = detectPaipuPlatformAndRoom(
        makePaipu({ paipu_url: '11111111-2222-3333-4444-555555555555', title_disp: title }),
      );
      expect(det.platform).toBe('holojong');
      expect(det.roomKey).toBe(expectedKey);
    }
  });

  it('applies separate 4P/3P defaults, Majsoul Throne Saint->C / Celestial->B rule, and overrides', () => {
    const jade = makePaipu({
      paipu_url: 'https://game.mahjongsoul.com/?paipu=261226-c97c1710-251e-4a99-804d-cf7b14f82014',
      rule_disp: '玉の間南喰赤',
    });
    const throne = makePaipu({
      paipu_url: 'https://game.mahjongsoul.com/?paipu=261226-c97c1710-251e-4a99-804d-cf7b14f82014',
      rule_disp: '王座の間南喰赤',
    });
    const throneWithRanks = makePaipu({
      paipu_url: 'https://game.mahjongsoul.com/?paipu=261226-c97c1710-251e-4a99-804d-cf7b14f82014',
      rule_disp: '王座の間南喰赤',
      seats: [
        { seat_id: 0, nickname: 'A', dan: '雀聖★2' },
        { seat_id: 1, nickname: 'B', dan: '魂天Lv3' },
        { seat_id: 2, nickname: 'C', dan: '작성★1' },
        { seat_id: 3, nickname: 'D', dan: '혼천Lv1' },
      ],
    });
    const rc = makePaipu({ paipu_url: 'dbuach902h9dub5gkd6g', title_disp: '銀河' });

    // Built-in 4P defaults: Majsoul Jade=C, Throne=B (or C when selected seat is Saint),
    // Tenhou all=C, RC all=B, Holo 4P all=B
    expect(recommendedMiaiBotForPaipu(jade, 0)).toBe('C');
    expect(recommendedMiaiBotForPaipu(throne, 0)).toBe('B');
    expect(recommendedMiaiBotForPaipu(throneWithRanks, 0)).toBe('C');
    expect(recommendedMiaiBotForPaipu(throneWithRanks, 1)).toBe('B');
    expect(recommendedMiaiBotForPaipu(throneWithRanks, 2)).toBe('C');
    expect(recommendedMiaiBotForPaipu(throneWithRanks, 3)).toBe('B');
    expect(recommendedMiaiBotForPaipu(rc, 0)).toBe('B');
    expect(
      recommendedMiaiBotForPaipu(
        makePaipu({ mode: '4p', paipu_url: '11111111-2222-3333-4444-555555555555', title_disp: '홀로마작 래디언스' }),
        0,
      ),
    ).toBe('B');

    // Built-in 3P defaults: all non-Holo -> B; Holo Platinum/Radiance -> A, Bronze/Silver/Gold -> B
    expect(
      recommendedMiaiBotForPaipu(
        makePaipu({
          mode: '3p',
          paipu_url: 'https://game.mahjongsoul.com/?paipu=261226-c97c1710-251e-4a99-804d-cf7b14f82014',
          rule_disp: '玉の間南喰赤',
        }),
        0,
      ),
    ).toBe('B');
    expect(
      recommendedMiaiBotForPaipu(
        makePaipu({
          mode: '3p',
          paipu_url: 'https://tenhou.net/0/?log=2026102720gm-00b9-0000-6b0c0ca2',
          rule_disp: '三鳳南喰赤',
        }),
        0,
      ),
    ).toBe('B');
    expect(
      recommendedMiaiBotForPaipu(
        makePaipu({ mode: '3p', paipu_url: '11111111-2222-3333-4444-555555555555', title_disp: '홀로마작 플래티넘' }),
        0,
      ),
    ).toBe('A');
    expect(
      recommendedMiaiBotForPaipu(
        makePaipu({ mode: '3p', paipu_url: '11111111-2222-3333-4444-555555555555', title_disp: '홀로마작 래디언스' }),
        0,
      ),
    ).toBe('A');
    expect(
      recommendedMiaiBotForPaipu(
        makePaipu({ mode: '3p', paipu_url: '11111111-2222-3333-4444-555555555555', title_disp: '홀로마작 골드' }),
        0,
      ),
    ).toBe('B');

    // 4P platform override does NOT alter 3P
    setPlatformMiaiDefault('majsoul', 'A', '4p');
    expect(getInheritedBotForRoom('majsoul:jade', getRoomReviewPrefs(), '4p')).toBe('A');
    expect(getInheritedBotForRoom('majsoul:jade', getRoomReviewPrefs(), '3p')).toBe('B');
    expect(recommendedMiaiBotForPaipu(jade, 0)).toBe('A');
    expect(recommendedMiaiBotForPaipu(throneWithRanks, 0)).toBe('A');
    expect(recommendedMiaiBotForPaipu({ ...jade, mode: '3p' }, 0)).toBe('B');

    // 4P room override beats platform override; 3P override is independent
    setRoomMiaiDefault('majsoul:jade', 'C', '4p');
    setRoomMiaiDefault('majsoul:throne', 'B', '4p');
    setRoomMiaiDefault('riichicity:galaxy', 'H', '4p');
    setRoomMiaiDefault('riichicity:galaxy', 'A', '3p');
    expect(recommendedMiaiBotForPaipu(jade, 0)).toBe('C');
    expect(recommendedMiaiBotForPaipu(throneWithRanks, 0)).toBe('B');
    expect(recommendedMiaiBotForPaipu(rc, 0)).toBe('H');
    expect(countCustomRoomReviewPrefs(getRoomReviewPrefs(), '4p')).toBe(4);
    expect(countCustomRoomReviewPrefs(getRoomReviewPrefs(), '3p')).toBe(1);
    expect(countCustomRoomReviewPrefs(getRoomReviewPrefs())).toBe(5);

    const rc3p = makePaipu({ mode: '3p', paipu_url: 'dbuach902h9dub5gkd6g', title_disp: '銀河' });
    expect(resolveCustomMiaiBotForPaipu(rc3p)?.bot).toBe('A');
    expect(recommendedMiaiBotForPaipu(rc3p, 0)).toBe('A');

    // Reset 3P only keeps 4P overrides intact
    resetRoomReviewPrefs('3p');
    expect(countCustomRoomReviewPrefs(getRoomReviewPrefs(), '3p')).toBe(0);
    expect(countCustomRoomReviewPrefs(getRoomReviewPrefs(), '4p')).toBe(4);
    expect(recommendedMiaiBotForPaipu(rc3p, 0)).toBe('B');

    // Full reset restores clean built-in defaults
    resetRoomReviewPrefs();
    expect(countCustomRoomReviewPrefs(getRoomReviewPrefs())).toBe(0);
    expect(recommendedMiaiBotForPaipu(jade, 0)).toBe('C');
    expect(recommendedMiaiBotForPaipu(throneWithRanks, 0)).toBe('C');
    expect(recommendedMiaiBotForPaipu(throneWithRanks, 1)).toBe('B');
    expect(recommendedPrismV4StyleForPaipu(jade, 0)).toBe('defence');
    expect(recommendedPrismV4StyleForPaipu(throneWithRanks, 0)).toBe('defence');
    expect(recommendedPrismV4StyleForPaipu(throneWithRanks, 1)).toBe('balance');
    // Prism v4 per-platform and per-room overrides are independent of Miai overrides
    setRoomMiaiDefault('majsoul:jade', 'A', '4p');
    expect(recommendedPrismV4StyleForPaipu(jade, 0)).toBe('defence');
    setPlatformPrismDefault('majsoul', 'B');
    expect(recommendedPrismV4StyleForPaipu(jade, 0)).toBe('balance');
    setRoomPrismDefault('majsoul:jade', 'A');
    expect(recommendedPrismV4StyleForPaipu(jade, 0)).toBe('attack');
    expect(countCustomRoomReviewPrefs(getRoomReviewPrefs(), 'prism4p')).toBe(2);
    resetRoomReviewPrefs('prism4p');
    expect(countCustomRoomReviewPrefs(getRoomReviewPrefs(), 'prism4p')).toBe(0);
    expect(recommendedPrismV4StyleForPaipu(jade, 0)).toBe('defence');
    resetRoomReviewPrefs();
  });

  it('sanitizes invalid keys and bot values', () => {
    const clean = sanitizeRoomReviewPrefs({
      platforms: { majsoul: 'C', unknown: 'A', tenhou: 'Z' },
      rooms: { 'majsoul:jade': 'B', 'majsoul:invalid': 'A', 'tenhou:houou': 'X' },
      platforms3p: { majsoul: 'H', tenhou: 'A', unknown: 'B' },
      rooms3p: { 'holojong:platinum': 'C', 'majsoul:jade': 'H' },
      prismPlatforms4p: { majsoul: 'D', tenhou: 'C', unknown: 'B' },
      prismRooms4p: { 'majsoul:jade': 'A', 'majsoul:invalid': 'B', 'tenhou:houou': 'H' },
    });
    expect(clean).toEqual({
      platforms: { majsoul: 'C' },
      rooms: { 'majsoul:jade': 'B' },
      platforms3p: { majsoul: 'B', tenhou: 'A' },
      rooms3p: { 'holojong:platinum': 'C', 'majsoul:jade': 'B' },
      prismPlatforms4p: { majsoul: 'D' },
      prismRooms4p: { 'majsoul:jade': 'A' },
    });
  });
});
