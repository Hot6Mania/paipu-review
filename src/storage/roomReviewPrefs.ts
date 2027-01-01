/**
 * Per-game (platform) and per-room (탁) Miai default style preferences.
 *
 * Resolution precedence for a loaded paipu:
 *   1. User's explicit room override (e.g. `majsoul:jade` -> `'C'`)
 *   2. User's explicit platform override (e.g. `riichicity` -> `'B'`)
 *   3. Built-in room/rank default (e.g. Majsoul Bronze~Jade -> `'C'`, Throne/Heavenly -> `'B'`,
 *      Tenhou -> `'C'`, Riichi City / Holo -> `'B'`)
 */

import type { ParsedPaipu } from '../parsers/mjai.ts';

export type ReviewPlatformKey = 'majsoul' | 'tenhou' | 'riichicity' | 'holojong';
export type RoomPrefMode = '4p' | '3p';
export type RoomPrefScope = '4p' | '3p' | 'prism4p';
export type RoomMiaiBot = 'A' | 'B' | 'C' | 'H';
export type RoomMiaiBot3p = 'A' | 'B' | 'C';
export type RoomMiaiBotChoice = '' | RoomMiaiBot;
export type RoomPrismStyle = 'A' | 'B' | 'D';
export type RoomPrismStyleChoice = '' | RoomPrismStyle;

export const ROOM_MIAI_BOTS: readonly RoomMiaiBot[] = ['A', 'B', 'C', 'H'];
export const ROOM_MIAI_BOTS_3P: readonly RoomMiaiBot3p[] = ['A', 'B', 'C'];
export const ROOM_PRISM_STYLES: readonly RoomPrismStyle[] = ['A', 'B', 'D'];
export const ROOM_PRISM_STYLE_SHORT: Record<RoomPrismStyle, string> = {
  A: 'ATK',
  B: 'BAL',
  D: 'DEF',
};

export function miaiBotToPrismStyle(bot: RoomMiaiBot): RoomPrismStyle {
  if (bot === 'A') return 'A';
  if (bot === 'C') return 'D';
  return 'B';
}

export type ReviewRoomKey =
  | 'majsoul:bronze'
  | 'majsoul:silver'
  | 'majsoul:gold'
  | 'majsoul:jade'
  | 'majsoul:throne'
  | 'majsoul:heavenly'
  | 'tenhou:ippan'
  | 'tenhou:joukyuu'
  | 'tenhou:tokujou'
  | 'tenhou:houou'
  | 'riichicity:nova'
  | 'riichicity:moon'
  | 'riichicity:sun'
  | 'riichicity:galaxy'
  | 'holojong:bronze'
  | 'holojong:silver'
  | 'holojong:gold'
  | 'holojong:platinum'
  | 'holojong:radiance';

export interface ReviewRoomDef {
  key: ReviewRoomKey;
  platform: ReviewPlatformKey;
  label: string;
  defaultBot: RoomMiaiBot;
  /** Optional 3P-specific built-in default (e.g. Holo Platinum/Radiance 3P -> 'A'). */
  defaultBot3p?: RoomMiaiBot;
}

export interface ReviewPlatformGroup {
  platform: ReviewPlatformKey;
  label: string;
  defaultBot: RoomMiaiBot;
  defaultBot3p: RoomMiaiBot3p;
  rooms: readonly ReviewRoomDef[];
}

export const REVIEW_PLATFORM_GROUPS: readonly ReviewPlatformGroup[] = [
  {
    platform: 'majsoul',
    label: '작혼',
    defaultBot: 'C',
    defaultBot3p: 'B',
    rooms: [
      { key: 'majsoul:bronze', platform: 'majsoul', label: '동탁', defaultBot: 'C' },
      { key: 'majsoul:silver', platform: 'majsoul', label: '은탁', defaultBot: 'C' },
      { key: 'majsoul:gold', platform: 'majsoul', label: '금탁', defaultBot: 'C' },
      { key: 'majsoul:jade', platform: 'majsoul', label: '옥탁', defaultBot: 'C' },
      { key: 'majsoul:throne', platform: 'majsoul', label: '왕좌탁', defaultBot: 'B' },
      { key: 'majsoul:heavenly', platform: 'majsoul', label: '천외천', defaultBot: 'B' },
    ],
  },
  {
    platform: 'tenhou',
    label: '천봉',
    defaultBot: 'C',
    defaultBot3p: 'B',
    rooms: [
      { key: 'tenhou:ippan', platform: 'tenhou', label: '일반탁', defaultBot: 'C' },
      { key: 'tenhou:joukyuu', platform: 'tenhou', label: '상탁', defaultBot: 'C' },
      { key: 'tenhou:tokujou', platform: 'tenhou', label: '특상탁', defaultBot: 'C' },
      { key: 'tenhou:houou', platform: 'tenhou', label: '봉황탁', defaultBot: 'C' },
    ],
  },
  {
    platform: 'riichicity',
    label: '마작일번가',
    defaultBot: 'B',
    defaultBot3p: 'B',
    rooms: [
      { key: 'riichicity:nova', platform: 'riichicity', label: '신성', defaultBot: 'B' },
      { key: 'riichicity:moon', platform: 'riichicity', label: '하월', defaultBot: 'B' },
      { key: 'riichicity:sun', platform: 'riichicity', label: '염양', defaultBot: 'B' },
      { key: 'riichicity:galaxy', platform: 'riichicity', label: '은하', defaultBot: 'B' },
    ],
  },
  {
    platform: 'holojong',
    label: '홀로라이브 마작',
    defaultBot: 'B',
    defaultBot3p: 'B',
    rooms: [
      { key: 'holojong:bronze', platform: 'holojong', label: '브론즈', defaultBot: 'B' },
      { key: 'holojong:silver', platform: 'holojong', label: '실버', defaultBot: 'B' },
      { key: 'holojong:gold', platform: 'holojong', label: '골드', defaultBot: 'B' },
      { key: 'holojong:platinum', platform: 'holojong', label: '플래티넘', defaultBot: 'B', defaultBot3p: 'A' },
      { key: 'holojong:radiance', platform: 'holojong', label: '래디언스', defaultBot: 'B', defaultBot3p: 'A' },
    ],
  },
];

const VALID_PLATFORMS = new Set<string>(REVIEW_PLATFORM_GROUPS.map((g) => g.platform));
const ROOM_DEF_BY_KEY = new Map<string, ReviewRoomDef>(
  REVIEW_PLATFORM_GROUPS.flatMap((g) => g.rooms.map((r) => [r.key, r] as const)),
);
const GROUP_BY_PLATFORM = new Map<ReviewPlatformKey, ReviewPlatformGroup>(
  REVIEW_PLATFORM_GROUPS.map((g) => [g.platform, g]),
);

export interface RoomReviewPrefs {
  platforms: Partial<Record<ReviewPlatformKey, RoomMiaiBot>>;
  rooms: Partial<Record<ReviewRoomKey, RoomMiaiBot>>;
  platforms3p: Partial<Record<ReviewPlatformKey, RoomMiaiBot3p>>;
  rooms3p: Partial<Record<ReviewRoomKey, RoomMiaiBot3p>>;
  prismPlatforms4p: Partial<Record<ReviewPlatformKey, RoomPrismStyle>>;
  prismRooms4p: Partial<Record<ReviewRoomKey, RoomPrismStyle>>;
}

const STORAGE_KEY = 'pr_room_review_prefs_v1';
const STORAGE_TS_KEY = 'pr_room_review_prefs_ts_v1';

function isValidBot(v: unknown): v is RoomMiaiBot {
  return v === 'A' || v === 'B' || v === 'C' || v === 'H';
}

function isValidBot3p(v: unknown): v is RoomMiaiBot3p {
  return v === 'A' || v === 'B' || v === 'C';
}

function isValidPrismStyle(v: unknown): v is RoomPrismStyle {
  return v === 'A' || v === 'B' || v === 'D';
}

function emptyRoomReviewPrefs(): RoomReviewPrefs {
  return {
    platforms: {},
    rooms: {},
    platforms3p: {},
    rooms3p: {},
    prismPlatforms4p: {},
    prismRooms4p: {},
  };
}

export function sanitizeRoomReviewPrefs(raw: unknown): RoomReviewPrefs {
  const out = emptyRoomReviewPrefs();
  if (!raw || typeof raw !== 'object') return out;
  const obj = raw as Record<string, unknown>;
  if (obj.platforms && typeof obj.platforms === 'object') {
    for (const [k, v] of Object.entries(obj.platforms as Record<string, unknown>)) {
      if (VALID_PLATFORMS.has(k) && isValidBot(v)) {
        out.platforms[k as ReviewPlatformKey] = v;
      }
    }
  }
  if (obj.rooms && typeof obj.rooms === 'object') {
    for (const [k, v] of Object.entries(obj.rooms as Record<string, unknown>)) {
      if (ROOM_DEF_BY_KEY.has(k) && isValidBot(v)) {
        out.rooms[k as ReviewRoomKey] = v;
      }
    }
  }
  if (obj.platforms3p && typeof obj.platforms3p === 'object') {
    for (const [k, v] of Object.entries(obj.platforms3p as Record<string, unknown>)) {
      if (VALID_PLATFORMS.has(k)) {
        if (isValidBot3p(v)) out.platforms3p[k as ReviewPlatformKey] = v;
        else if (v === 'H') out.platforms3p[k as ReviewPlatformKey] = 'B';
      }
    }
  }
  if (obj.rooms3p && typeof obj.rooms3p === 'object') {
    for (const [k, v] of Object.entries(obj.rooms3p as Record<string, unknown>)) {
      if (ROOM_DEF_BY_KEY.has(k)) {
        if (isValidBot3p(v)) out.rooms3p[k as ReviewRoomKey] = v;
        else if (v === 'H') out.rooms3p[k as ReviewRoomKey] = 'B';
      }
    }
  }
  if (obj.prismPlatforms4p && typeof obj.prismPlatforms4p === 'object') {
    for (const [k, v] of Object.entries(obj.prismPlatforms4p as Record<string, unknown>)) {
      if (VALID_PLATFORMS.has(k) && isValidPrismStyle(v)) {
        out.prismPlatforms4p[k as ReviewPlatformKey] = v;
      }
    }
  }
  if (obj.prismRooms4p && typeof obj.prismRooms4p === 'object') {
    for (const [k, v] of Object.entries(obj.prismRooms4p as Record<string, unknown>)) {
      if (ROOM_DEF_BY_KEY.has(k) && isValidPrismStyle(v)) {
        out.prismRooms4p[k as ReviewRoomKey] = v;
      }
    }
  }
  return out;
}

export function getRoomReviewPrefs(): RoomReviewPrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return emptyRoomReviewPrefs();
    return sanitizeRoomReviewPrefs(JSON.parse(raw));
  } catch {
    return emptyRoomReviewPrefs();
  }
}

export function getRoomReviewPrefsUpdatedAt(): number {
  try {
    return Number(localStorage.getItem(STORAGE_TS_KEY) || '0') || 0;
  } catch {
    return 0;
  }
}

export function countCustomRoomReviewPrefs(prefs: RoomReviewPrefs, scope?: RoomPrefScope): number {
  const c4 = Object.keys(prefs.platforms).length + Object.keys(prefs.rooms).length;
  const c3 = Object.keys(prefs.platforms3p).length + Object.keys(prefs.rooms3p).length;
  const cp = Object.keys(prefs.prismPlatforms4p).length + Object.keys(prefs.prismRooms4p).length;
  if (scope === '4p') return c4;
  if (scope === '3p') return c3;
  if (scope === 'prism4p') return cp;
  return c4 + c3 + cp;
}

export function saveRoomReviewPrefs(
  prefs: RoomReviewPrefs,
  updatedAt = Date.now(),
  strict = false,
): RoomReviewPrefs {
  const clean = sanitizeRoomReviewPrefs(prefs);
  try {
    if (countCustomRoomReviewPrefs(clean) > 0) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
    } else {
      localStorage.removeItem(STORAGE_KEY);
    }
    localStorage.setItem(STORAGE_TS_KEY, String(updatedAt));
  } catch {
    if (strict) throw new Error('탁별 복기 설정을 저장하지 못했습니다.');
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('pr-state-changed'));
  }
  return clean;
}

export function setPlatformMiaiDefault(
  platform: ReviewPlatformKey,
  bot: RoomMiaiBotChoice,
  mode: RoomPrefMode = '4p',
): RoomReviewPrefs {
  const cur = getRoomReviewPrefs();
  if (mode === '3p') {
    if (bot && isValidBot3p(bot)) cur.platforms3p[platform] = bot;
    else if (bot === 'H') cur.platforms3p[platform] = 'B';
    else delete cur.platforms3p[platform];
  } else {
    if (bot && isValidBot(bot)) cur.platforms[platform] = bot;
    else delete cur.platforms[platform];
  }
  return saveRoomReviewPrefs(cur);
}

export function setRoomMiaiDefault(
  roomKey: ReviewRoomKey,
  bot: RoomMiaiBotChoice,
  mode: RoomPrefMode = '4p',
): RoomReviewPrefs {
  const cur = getRoomReviewPrefs();
  if (mode === '3p') {
    if (bot && isValidBot3p(bot)) cur.rooms3p[roomKey] = bot;
    else if (bot === 'H') cur.rooms3p[roomKey] = 'B';
    else delete cur.rooms3p[roomKey];
  } else {
    if (bot && isValidBot(bot)) cur.rooms[roomKey] = bot;
    else delete cur.rooms[roomKey];
  }
  return saveRoomReviewPrefs(cur);
}

export function setPlatformPrismDefault(
  platform: ReviewPlatformKey,
  style: RoomPrismStyleChoice,
): RoomReviewPrefs {
  const cur = getRoomReviewPrefs();
  if (style && isValidPrismStyle(style)) cur.prismPlatforms4p[platform] = style;
  else delete cur.prismPlatforms4p[platform];
  return saveRoomReviewPrefs(cur);
}

export function setRoomPrismDefault(
  roomKey: ReviewRoomKey,
  style: RoomPrismStyleChoice,
): RoomReviewPrefs {
  const cur = getRoomReviewPrefs();
  if (style && isValidPrismStyle(style)) cur.prismRooms4p[roomKey] = style;
  else delete cur.prismRooms4p[roomKey];
  return saveRoomReviewPrefs(cur);
}

export function resetRoomReviewPrefs(scope?: RoomPrefScope): RoomReviewPrefs {
  if (scope === '4p') {
    const cur = getRoomReviewPrefs();
    return saveRoomReviewPrefs({ ...cur, platforms: {}, rooms: {} });
  }
  if (scope === '3p') {
    const cur = getRoomReviewPrefs();
    return saveRoomReviewPrefs({ ...cur, platforms3p: {}, rooms3p: {} });
  }
  if (scope === 'prism4p') {
    const cur = getRoomReviewPrefs();
    return saveRoomReviewPrefs({ ...cur, prismPlatforms4p: {}, prismRooms4p: {} });
  }
  return saveRoomReviewPrefs(emptyRoomReviewPrefs());
}

export function getRoomDef(roomKey: ReviewRoomKey): ReviewRoomDef | undefined {
  return ROOM_DEF_BY_KEY.get(roomKey);
}

export function getPlatformGroup(platform: ReviewPlatformKey): ReviewPlatformGroup | undefined {
  return GROUP_BY_PLATFORM.get(platform);
}

/** Built-in default Miai bot for a platform in the given mode. */
export function getBuiltinBotForPlatform(
  platform: ReviewPlatformKey,
  mode: RoomPrefMode = '4p',
): RoomMiaiBot {
  const g = GROUP_BY_PLATFORM.get(platform);
  if (!g) return 'B';
  return mode === '3p' ? g.defaultBot3p : g.defaultBot;
}

/** Built-in default Miai bot for a room (3P defaults to 'B' everywhere except Holo Platinum/Radiance -> 'A'). */
export function getBuiltinBotForRoom(
  roomKey: ReviewRoomKey,
  mode: RoomPrefMode = '4p',
): RoomMiaiBot {
  const def = ROOM_DEF_BY_KEY.get(roomKey);
  if (!def) return 'B';
  if (mode === '3p') return def.defaultBot3p ?? 'B';
  return def.defaultBot;
}

/** Resolve what bot a room inherits if the room itself has no explicit override for that mode. */
export function getInheritedBotForRoom(
  roomKey: ReviewRoomKey,
  prefs: RoomReviewPrefs,
  mode: RoomPrefMode = '4p',
): RoomMiaiBot {
  const def = ROOM_DEF_BY_KEY.get(roomKey);
  if (!def) return 'B';
  const platMap = mode === '3p' ? prefs.platforms3p : prefs.platforms;
  if (platMap[def.platform]) return platMap[def.platform]!;
  return getBuiltinBotForRoom(roomKey, mode);
}

export function getInheritedBotLabelForRoom(
  roomKey: ReviewRoomKey,
  prefs: RoomReviewPrefs,
  mode: RoomPrefMode = '4p',
): string {
  const def = ROOM_DEF_BY_KEY.get(roomKey);
  if (!def) return 'B';
  const platMap = mode === '3p' ? prefs.platforms3p : prefs.platforms;
  if (platMap[def.platform]) return platMap[def.platform]!;
  if (mode === '4p' && roomKey === 'majsoul:throne') {
    return 'B·작성C';
  }
  return getBuiltinBotForRoom(roomKey, mode);
}

/** Built-in 4P Prism v4 default style matching Miai 4P (Miai B -> B, Miai C -> D, Miai A -> A). */
export function getBuiltinPrismStyleForPlatform(platform: ReviewPlatformKey): RoomPrismStyle {
  return miaiBotToPrismStyle(getBuiltinBotForPlatform(platform, '4p'));
}

export function getBuiltinPrismStyleForRoom(roomKey: ReviewRoomKey): RoomPrismStyle {
  return miaiBotToPrismStyle(getBuiltinBotForRoom(roomKey, '4p'));
}

export function getInheritedPrismStyleLabelForRoom(
  roomKey: ReviewRoomKey,
  prefs: RoomReviewPrefs,
): string {
  const def = ROOM_DEF_BY_KEY.get(roomKey);
  if (!def) return 'BAL';
  const platChoice = prefs.prismPlatforms4p[def.platform];
  if (platChoice) return ROOM_PRISM_STYLE_SHORT[platChoice];
  if (roomKey === 'majsoul:throne') {
    return 'BAL·작성DEF';
  }
  return ROOM_PRISM_STYLE_SHORT[getBuiltinPrismStyleForRoom(roomKey)];
}

export interface DetectedPaipuRoom {
  platform: ReviewPlatformKey | null;
  platformLabel: string;
  roomKey: ReviewRoomKey | null;
  roomLabel: string;
}

const MAJSOUL_REF_RE =
  /(\d{6}-[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})/;
const TENHOU_LOG_RE =
  /(\d{10}gm-([0-9a-fA-F]{4})-[0-9a-fA-F]{4,5}-[0-9a-fA-F]{8})/i;
const HOLO_UUID_RE =
  /(?:^|[\s/:=?&#])([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})(?:@[0-3])?(?=$|[\s"'<>),.;&#?/.])/;
const RIICHI_CITY_ID_RE = /^([a-zA-Z0-9]{20})(?:@[0-3])?$/;

export function detectPaipuPlatformAndRoom(
  paipu: Pick<ParsedPaipu, 'paipu_url' | 'source_name' | 'paipu_id' | 'rule_disp' | 'title_disp'> | null,
): DetectedPaipuRoom {
  if (!paipu) {
    return { platform: null, platformLabel: '', roomKey: null, roomLabel: '' };
  }
  const url = String(paipu.paipu_url || '').trim();
  const src = String(paipu.source_name || '').trim();
  const srcBase = src.replace(/\.(json|jsonl|txt)$/i, '').trim();
  const pid = String(paipu.paipu_id || '').trim();
  const ruleDisp = String(paipu.rule_disp || '').trim();
  const titleDisp = String(paipu.title_disp || '').trim();
  const refText = `${url} ${src} ${pid}`;
  const metaText = `${ruleDisp} ${titleDisp} ${src}`;

  let platform: ReviewPlatformKey | null = null;
  if (
    /mahjongsoul|maj-soul|majsoul/i.test(url) ||
    MAJSOUL_REF_RE.test(refText) ||
    /銅[の之]間|銀[の之]間|金[の之]間|玉[の之]間|王座[の之]?間?|天上の殿|天外天|동탁|은탁|금탁|옥탁|왕좌탁|천외천|천상의전|Jade Room|Throne Room|Heavenly Realm/i.test(
      metaText,
    )
  ) {
    platform = 'majsoul';
  } else if (
    /tenhou\.net/i.test(url) ||
    TENHOU_LOG_RE.test(refText) ||
    /[三四][般上特鳳][東南]|鳳凰卓|特上卓|上級卓|一般卓|봉황탁|특상탁|상탁|일반탁/i.test(metaText)
  ) {
    platform = 'tenhou';
  } else if (
    /mahjong-jp|riichicity|riichi-city|janryumon/i.test(url) ||
    RIICHI_CITY_ID_RE.test(srcBase) ||
    RIICHI_CITY_ID_RE.test(url) ||
    /新星|霞月|炎陽|銀河|신성|하월|염양|은하|Hazy\s*Moon|Blazing\s*Sun|Galaxy\s*Room|Riichi\s*City/i.test(
      metaText,
    )
  ) {
    platform = 'riichicity';
  } else if (
    /holo-jong|holo-paipu|holo-tracker|ホロじゃん|홀로마작|홀로라이브/i.test(`${url} ${metaText}`) ||
    HOLO_UUID_RE.test(refText)
  ) {
    platform = 'holojong';
  }

  let roomKey: ReviewRoomKey | null = null;
  if (platform === 'majsoul') {
    if (/天上の殿|天外天|천외천|천상의전|Heavenly\s*Realm|Celestial\s*Hall/i.test(metaText)) {
      roomKey = 'majsoul:heavenly';
    } else if (/王座|왕좌|Throne/i.test(metaText)) {
      roomKey = 'majsoul:throne';
    } else if (/玉[の之]間|三玉|옥탁|Jade/i.test(metaText)) {
      roomKey = 'majsoul:jade';
    } else if (/金[の之]間|三金|금탁|Gold/i.test(metaText)) {
      roomKey = 'majsoul:gold';
    } else if (/銀[の之]間|三銀|은탁|Silver/i.test(metaText)) {
      roomKey = 'majsoul:silver';
    } else if (/銅[の之]間|三銅|동탁|Bronze/i.test(metaText)) {
      roomKey = 'majsoul:bronze';
    }
  } else if (platform === 'tenhou') {
    if (/鳳凰|[三四]鳳|봉황/i.test(metaText)) {
      roomKey = 'tenhou:houou';
    } else if (/特上|[三四]特|특상/i.test(metaText)) {
      roomKey = 'tenhou:tokujou';
    } else if (/上級|[三四]上|상탁|상급/i.test(metaText)) {
      roomKey = 'tenhou:joukyuu';
    } else if (/一般|[三四]般|일반/i.test(metaText)) {
      roomKey = 'tenhou:ippan';
    } else {
      const gm = TENHOU_LOG_RE.exec(refText);
      if (gm) {
        const goType = parseInt(gm[2], 16);
        if (Number.isFinite(goType)) {
          const tier = ((goType & 0x20) >> 5) | ((goType & 0x80) >> 6);
          const keys: ReviewRoomKey[] = [
            'tenhou:ippan',
            'tenhou:joukyuu',
            'tenhou:tokujou',
            'tenhou:houou',
          ];
          roomKey = keys[tier] ?? 'tenhou:ippan';
        }
      }
    }
  } else if (platform === 'riichicity') {
    if (/銀河|은하|Galaxy|All\s*Last/i.test(metaText)) {
      roomKey = 'riichicity:galaxy';
    } else if (/炎陽|염양|Blazing\s*Sun|\bSun\b/i.test(metaText)) {
      roomKey = 'riichicity:sun';
    } else if (/霞月|하월|Hazy\s*Moon|\bMoon\b/i.test(metaText)) {
      roomKey = 'riichicity:moon';
    } else if (/新星|신성|Rising\s*Star|\bNova\b|Novice/i.test(metaText)) {
      roomKey = 'riichicity:nova';
    }
  } else if (platform === 'holojong') {
    if (/래디언스|라디언스|ラディアンス|レディアンス|Radiant|Radiance/i.test(metaText)) {
      roomKey = 'holojong:radiance';
    } else if (/플래티넘|プラチナ|Platinum/i.test(metaText)) {
      roomKey = 'holojong:platinum';
    } else if (/골드|ゴールド|Gold/i.test(metaText)) {
      roomKey = 'holojong:gold';
    } else if (/실버|シルバー|Silver/i.test(metaText)) {
      roomKey = 'holojong:silver';
    } else if (/브론즈|ブロンズ|Bronze/i.test(metaText)) {
      roomKey = 'holojong:bronze';
    }
  }

  const group = platform ? GROUP_BY_PLATFORM.get(platform) : undefined;
  const roomDef = roomKey ? ROOM_DEF_BY_KEY.get(roomKey) : undefined;
  return {
    platform,
    platformLabel: group?.label ?? '',
    roomKey,
    roomLabel: roomDef?.label ?? '',
  };
}

export interface ResolvedMiaiBotResult {
  bot: RoomMiaiBot;
  source: 'room' | 'platform' | 'builtin';
  detected: DetectedPaipuRoom;
}

/**
 * Resolve user's configured room/platform Miai bot override if set; returns null if
 * neither room nor platform has a custom override (caller falls back to built-in logic).
 */
export function resolveCustomMiaiBotForPaipu(
  paipu: Pick<ParsedPaipu, 'paipu_url' | 'source_name' | 'paipu_id' | 'rule_disp' | 'title_disp' | 'mode'> | null,
  prefs: RoomReviewPrefs = getRoomReviewPrefs(),
): ResolvedMiaiBotResult | null {
  const detected = detectPaipuPlatformAndRoom(paipu);
  const mode: RoomPrefMode = paipu?.mode === '3p' ? '3p' : '4p';
  const roomMap = mode === '3p' ? prefs.rooms3p : prefs.rooms;
  const platMap = mode === '3p' ? prefs.platforms3p : prefs.platforms;
  const sanitizeForMode = (bot: RoomMiaiBot): RoomMiaiBot =>
    mode === '3p' && bot === 'H' ? 'B' : bot;

  if (detected.roomKey && roomMap[detected.roomKey]) {
    return {
      bot: sanitizeForMode(roomMap[detected.roomKey]!),
      source: 'room',
      detected,
    };
  }
  if (detected.platform && platMap[detected.platform]) {
    return {
      bot: sanitizeForMode(platMap[detected.platform]!),
      source: 'platform',
      detected,
    };
  }
  return null;
}

export interface ResolvedPrismStyleResult {
  style: RoomPrismStyle;
  source: 'room' | 'platform';
  detected: DetectedPaipuRoom;
}

/**
 * Resolve user's explicit 4P Prism v4 room/platform override if configured; returns null
 * when left on automatic so callers fall back to the built-in 4P room/rank defaults.
 */
export function resolveCustomPrismStyleForPaipu(
  paipu: Pick<ParsedPaipu, 'paipu_url' | 'source_name' | 'paipu_id' | 'rule_disp' | 'title_disp' | 'mode'> | null,
  prefs: RoomReviewPrefs = getRoomReviewPrefs(),
): ResolvedPrismStyleResult | null {
  if (!paipu || paipu.mode !== '4p') return null;
  const detected = detectPaipuPlatformAndRoom(paipu);
  if (detected.roomKey && prefs.prismRooms4p[detected.roomKey]) {
    return {
      style: prefs.prismRooms4p[detected.roomKey]!,
      source: 'room',
      detected,
    };
  }
  if (detected.platform && prefs.prismPlatforms4p[detected.platform]) {
    return {
      style: prefs.prismPlatforms4p[detected.platform]!,
      source: 'platform',
      detected,
    };
  }
  return null;
}

/**
 * Resolve the effective Miai bot for a paipu/review including built-in room/platform defaults.
 */
export function resolveEffectiveMiaiBotForPaipu(
  paipu: Pick<ParsedPaipu, 'paipu_url' | 'source_name' | 'paipu_id' | 'rule_disp' | 'title_disp' | 'mode'> | null,
  prefs: RoomReviewPrefs = getRoomReviewPrefs(),
): ResolvedMiaiBotResult {
  const custom = resolveCustomMiaiBotForPaipu(paipu, prefs);
  if (custom) return custom;
  const detected = detectPaipuPlatformAndRoom(paipu);
  const mode: RoomPrefMode = paipu?.mode === '3p' ? '3p' : '4p';
  const sanitizeForMode = (bot: RoomMiaiBot): RoomMiaiBot =>
    mode === '3p' && bot === 'H' ? 'B' : bot;
  const roomDef = detected.roomKey ? ROOM_DEF_BY_KEY.get(detected.roomKey) : undefined;
  if (roomDef) {
    const defBot = mode === '3p' && roomDef.defaultBot3p ? roomDef.defaultBot3p : roomDef.defaultBot;
    return { bot: sanitizeForMode(defBot), source: 'builtin', detected };
  }
  const group = detected.platform ? GROUP_BY_PLATFORM.get(detected.platform) : undefined;
  if (group) {
    const defBot = mode === '3p' ? group.defaultBot3p : group.defaultBot;
    return { bot: sanitizeForMode(defBot), source: 'builtin', detected };
  }
  return { bot: 'B', source: 'builtin', detected };
}

export type PlayOnEnginePref = 'prism' | 'review' | 'miai' | 'pxr' | 'lobby';
const PLAYON_ENGINE_KEY = 'pr_playon_engine_pref_v1';

export function getPlayOnEnginePref(): PlayOnEnginePref {
  try {
    const raw = localStorage.getItem(PLAYON_ENGINE_KEY);
    if (raw === 'prism' || raw === 'review' || raw === 'miai' || raw === 'pxr' || raw === 'lobby') return raw;
  } catch {
    // ignore
  }
  return 'prism';
}

export function setPlayOnEnginePref(pref: PlayOnEnginePref): void {
  try {
    localStorage.setItem(PLAYON_ENGINE_KEY, pref);
  } catch {
    // ignore
  }
}
