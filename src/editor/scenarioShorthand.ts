/**
 * Mahjong shorthand parser & formatter for Scenario Studio.
 * Supports:
 *  - Standard tenhou/mpsz shorthand: `123m456p0s11z` (`0m/0p/0s` -> `5mr/5pr/5sr`)
 *  - Red prefix shorthand: `r5m`, `r5p`, `r5s`, `5mr`, `5pr`, `5sr`
 *  - Honor letters: `E S W N P F C` or `1z..7z`
 */

import type { GameMode } from '../engines/types.ts';
import { sortMjaiTiles, TILE_ORDER, TILE_ORDER_3P } from '../engines/boardEdit.ts';

const VALID_4P = new Set(TILE_ORDER);
const VALID_3P = new Set(TILE_ORDER_3P);
const HONOR_BY_NUM: Record<string, string> = {
  '1': 'E',
  '2': 'S',
  '3': 'W',
  '4': 'N',
  '5': 'P',
  '6': 'F',
  '7': 'C',
};
const NUM_BY_HONOR: Record<string, string> = {
  E: '1',
  S: '2',
  W: '3',
  N: '4',
  P: '5',
  F: '6',
  C: '7',
};
const HONOR_BY_KO: Record<string, string> = {
  동: 'E',
  남: 'S',
  서: 'W',
  북: 'N',
  백: 'P',
  발: 'F',
  중: 'C',
};

export interface ShorthandParseResult {
  tiles: string[];
  invalidTokens: string[];
}

/** Format any internal MJAI tile code into standard mpsz user notation (`E..C` -> `1z..7z`, `5mr/p/s` -> `0m/p/s`). */
export function formatTileCodeZ(raw: string): string {
  const t = normalizeEditorTile(raw);
  if (!t) return '';
  if (NUM_BY_HONOR[t]) return `${NUM_BY_HONOR[t]}z`;
  if (t === '5mr') return '0m';
  if (t === '5pr') return '0p';
  if (t === '5sr') return '0s';
  return t;
}

export function normalizeEditorTile(raw: string): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s === '0m' || s === 'r5m' || s === '5mr') return '5mr';
  if (s === '0p' || s === 'r5p' || s === '5pr') return '5pr';
  if (s === '0s' || s === 'r5s' || s === '5sr') return '5sr';
  if (HONOR_BY_KO[s]) return HONOR_BY_KO[s];
  if (s.length === 2 && (s[1] === 'z' || s[1] === 'Z') && HONOR_BY_NUM[s[0]]) {
    return HONOR_BY_NUM[s[0]];
  }
  const up = s.toUpperCase();
  if (NUM_BY_HONOR[up]) return up;
  const low = s.toLowerCase();
  if (/^[1-9][mps]$/.test(low)) return low;
  return s;
}

export function parseShorthandTiles(input: string, mode: GameMode = '4p'): ShorthandParseResult {
  const valid = mode === '3p' ? VALID_3P : VALID_4P;
  const tiles: string[] = [];
  const invalidTokens: string[] = [];
  const clean = String(input || '').trim();
  if (!clean) return { tiles, invalidTokens };

  // Split by whitespace/commas first so tokens like "5mr E 3p" or compact "123m0p11z" both work
  const chunks = clean.split(/[\s,]+/).filter(Boolean);

  for (const chunk of chunks) {
    // Direct single MJAI token like 5mr / r5p / E / 3p
    const direct = normalizeEditorTile(chunk);
    if (valid.has(direct)) {
      tiles.push(direct);
      continue;
    }

    // Parse compact mpsz / honor stream character by character
    let digits: string[] = [];
    let i = 0;
    let chunkOk = true;
    const chunkTiles: string[] = [];

    while (i < chunk.length) {
      const ch = chunk[i];
      if (ch >= '0' && ch <= '9') {
        digits.push(ch);
        i++;
        continue;
      }
      if ((ch === 'r' || ch === 'R') && chunk[i + 1] === '5') {
        digits.push('0');
        i += 2;
        continue;
      }
      const low = ch.toLowerCase();
      if (low === 'm' || low === 'p' || low === 's' || low === 'z') {
        if (digits.length === 0) {
          chunkOk = false;
          i++;
          continue;
        }
        // Check trailing 'r' right after suit? e.g. "5mr"
        const nextR = (low === 'm' || low === 'p' || low === 's') && (chunk[i + 1] === 'r' || chunk[i + 1] === 'R');
        for (let di = 0; di < digits.length; di++) {
          const d = digits[di];
          let tok = '';
          if (low === 'z') {
            tok = HONOR_BY_NUM[d] ?? '';
          } else if (d === '0' || (nextR && di === digits.length - 1 && d === '5')) {
            tok = `5${low}r`;
          } else {
            tok = `${d}${low}`;
          }
          if (tok && valid.has(tok)) {
            chunkTiles.push(tok);
          } else {
            invalidTokens.push(`${d}${low}`);
          }
        }
        digits = [];
        i += nextR ? 2 : 1;
        continue;
      }
      const koHonor = HONOR_BY_KO[ch];
      if (koHonor) {
        if (digits.length > 0) {
          invalidTokens.push(digits.join(''));
          digits = [];
        }
        if (valid.has(koHonor)) chunkTiles.push(koHonor);
        else invalidTokens.push(ch);
        i++;
        continue;
      }
      const up = ch.toUpperCase();
      if (NUM_BY_HONOR[up]) {
        if (digits.length > 0) {
          invalidTokens.push(digits.join(''));
          digits = [];
        }
        if (valid.has(up)) chunkTiles.push(up);
        else invalidTokens.push(ch);
        i++;
        continue;
      }
      chunkOk = false;
      invalidTokens.push(ch);
      i++;
    }

    if (digits.length > 0) {
      invalidTokens.push(digits.join(''));
    }
    if (chunkTiles.length > 0 || chunkOk) {
      tiles.push(...chunkTiles);
    }
  }

  return { tiles, invalidTokens };
}

export function formatShorthandTiles(tiles: string[], sort = false): string {
  const list = sort ? sortMjaiTiles(tiles) : tiles;
  const groups: Record<'m' | 'p' | 's' | 'z', string[]> = { m: [], p: [], s: [], z: [] };
  const flushOrder: Array<'m' | 'p' | 's' | 'z'> = ['m', 'p', 's', 'z'];

  if (sort) {
    for (const raw of list) {
      const t = normalizeEditorTile(raw);
      if (NUM_BY_HONOR[t]) {
        groups.z.push(NUM_BY_HONOR[t]);
      } else if (t === '5mr') {
        groups.m.push('0');
      } else if (t === '5pr') {
        groups.p.push('0');
      } else if (t === '5sr') {
        groups.s.push('0');
      } else if (t.length === 2 && (t[1] === 'm' || t[1] === 'p' || t[1] === 's')) {
        groups[t[1]].push(t[0]);
      }
    }
    return flushOrder.map((su) => (groups[su].length ? `${groups[su].join('')}${su}` : '')).join('');
  }

  // Order-preserving run-length grouping (ideal for rivers!)
  let out = '';
  let curSuit: 'm' | 'p' | 's' | 'z' | '' = '';
  let curBuf = '';
  const flush = () => {
    if (curBuf && curSuit) out += `${curBuf}${curSuit}`;
    curBuf = '';
    curSuit = '';
  };
  for (const raw of list) {
    const t = normalizeEditorTile(raw);
    let suit: 'm' | 'p' | 's' | 'z' | '' = '';
    let d = '';
    if (NUM_BY_HONOR[t]) {
      suit = 'z';
      d = NUM_BY_HONOR[t];
    } else if (t === '5mr') {
      suit = 'm';
      d = '0';
    } else if (t === '5pr') {
      suit = 'p';
      d = '0';
    } else if (t === '5sr') {
      suit = 's';
      d = '0';
    } else if (t.length === 2 && (t[1] === 'm' || t[1] === 'p' || t[1] === 's')) {
      suit = t[1];
      d = t[0];
    }
    if (!suit) continue;
    if (suit !== curSuit) {
      flush();
      curSuit = suit;
    }
    curBuf += d;
  }
  flush();
  return out;
}
